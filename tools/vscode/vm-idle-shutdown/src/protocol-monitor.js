"use strict";

const MAX_LINE_BYTES = 8 * 1024 * 1024;
const THREAD_STATUS_METHODS = new Set([
  "thread/list",
  "thread/read",
]);

function idKey(id) {
  return JSON.stringify(id);
}

class ProtocolMonitor {
  constructor({ now = () => Date.now(), onChange = () => {} } = {}) {
    this.now = now;
    this.onChange = onChange;
    this.pendingStarts = new Map();
    this.pendingThreadStatuses = new Map();
    this.activeTurns = new Set();
    this.activeThreads = new Set();
    this.uncertainThreads = new Set();
    this.clientBuffer = "";
    this.serverBuffer = "";
    this.ready = false;
    this.protocolFault = null;
    this.lastAgentActivityAt = this.now();
    this.activitySequence = 0;
  }

  acceptClientChunk(chunk) {
    this.clientBuffer = this.acceptChunk(this.clientBuffer, chunk, (message) => {
      this.handleClientMessage(message);
    });
  }

  acceptServerChunk(chunk) {
    this.serverBuffer = this.acceptChunk(this.serverBuffer, chunk, (message) => {
      this.handleServerMessage(message);
    });
  }

  finish() {
    if (this.clientBuffer.trim() || this.serverBuffer.trim()) {
      this.markFault("App Server closed with an incomplete protocol message.");
    }
  }

  acceptChunk(buffer, chunk, handleMessage) {
    let next = buffer + String(chunk);
    if (Buffer.byteLength(next, "utf8") > MAX_LINE_BYTES) {
      this.markFault("An App Server protocol line exceeded the safety limit.");
      return "";
    }

    for (;;) {
      const newline = next.indexOf("\n");
      if (newline < 0) {
        return next;
      }
      const line = next.slice(0, newline).trimEnd();
      next = next.slice(newline + 1);
      if (!line.trim()) {
        continue;
      }
      try {
        handleMessage(JSON.parse(line));
      } catch {
        this.markFault("An App Server protocol message could not be parsed.");
      }
    }
  }

  handleClientMessage(message) {
    if (message?.method === "initialized") {
      this.ready = true;
      this.changed(false);
      return;
    }

    if (message?.method === "turn/start") {
      this.ready = true;
      if (!Object.hasOwn(message, "id")) {
        this.markFault("A turn/start request did not contain an id.");
        return;
      }
      const key = idKey(message.id);
      if (this.pendingStarts.has(key) || this.pendingThreadStatuses.has(key)) {
        this.markFault("An App Server request reused an outstanding id.");
        return;
      }
      this.pendingStarts.set(key, message.params?.threadId || null);
      this.noteAgentActivity();
    } else if (THREAD_STATUS_METHODS.has(message?.method)) {
      this.ready = true;
      if (!Object.hasOwn(message, "id")) {
        this.markFault(`${message.method} did not contain an id.`);
        return;
      }
      const key = idKey(message.id);
      if (this.pendingStarts.has(key) || this.pendingThreadStatuses.has(key)) {
        this.markFault("An App Server request reused an outstanding id.");
        return;
      }
      this.pendingThreadStatuses.set(key, message.method);
      this.changed(false);
    }
  }

  handleServerMessage(message) {
    if (Object.hasOwn(message || {}, "id")) {
      this.handleResponse(message);
    }

    const method = message?.method;
    const params = message?.params || {};
    if (method === "turn/started") {
      this.ready = true;
      const turnId = params.turn?.id || params.turnId;
      if (turnId) {
        this.activeTurns.add(String(turnId));
      } else {
        this.markFault("A turn/started event did not contain a turn id.");
      }
      this.noteAgentActivity();
    } else if (method === "turn/completed") {
      this.finishTurn(params);
      this.noteAgentActivity();
    } else if (method === "thread/status/changed") {
      this.updateThreadStatus(params.threadId, params.status);
      this.noteAgentActivity();
    } else if (method === "thread/closed" || method === "thread/archived") {
      if (!params.threadId) {
        this.markFault(`${method} did not contain a thread id.`);
      } else {
        this.activeThreads.delete(String(params.threadId));
        this.uncertainThreads.delete(String(params.threadId));
      }
      this.noteAgentActivity();
    } else if (typeof method === "string" && (
      method.startsWith("item/") || method.startsWith("turn/") || method.startsWith("hook/")
    )) {
      this.noteAgentActivity();
    }
  }

  handleResponse(message) {
    const key = idKey(message.id);
    if (this.pendingStarts.has(key)) {
      this.handleTurnStartResponse(key, message);
    }
    if (this.pendingThreadStatuses.has(key)) {
      this.handleThreadStatusResponse(key, message);
    }
  }

  handleTurnStartResponse(key, message) {
    this.pendingStarts.delete(key);
    if (message.error) {
      this.changed(true);
      return;
    }
    const turnId = message.result?.turn?.id;
    if (!turnId) {
      this.markFault("A successful turn/start response did not contain a turn id.");
      return;
    }
    this.activeTurns.add(String(turnId));
    this.noteAgentActivity();
  }

  handleThreadStatusResponse(key, message) {
    const method = this.pendingThreadStatuses.get(key);
    this.pendingThreadStatuses.delete(key);
    if (message.error) {
      this.markFault(`${method} failed, so thread status could not be verified.`);
      return;
    }
    if (method === "thread/list" && message.result?.nextCursor != null) {
      this.markFault("A paginated thread/list response was incomplete.");
      return;
    }
    const threads = method === "thread/list" ? message.result?.data : [message.result?.thread];
    if (!Array.isArray(threads) || threads.some((thread) => !thread?.id || !thread?.status)) {
      this.markFault(`A successful ${method} response did not contain valid thread status.`);
      return;
    }
    for (const thread of threads) {
      this.updateThreadStatus(thread.id, thread.status);
    }
    this.changed(false);
  }

  finishTurn(params) {
    const turnId = params.turn?.id || params.turnId;
    if (!turnId) {
      this.markFault("A turn/completed event did not contain a turn id.");
      return;
    }
    this.activeTurns.delete(String(turnId));
  }

  updateThreadStatus(threadId, status) {
    if (!threadId || !status?.type) {
      this.markFault("A thread status event was incomplete.");
      return;
    }
    const key = String(threadId);
    this.activeThreads.delete(key);
    this.uncertainThreads.delete(key);
    if (status.type === "active") {
      this.activeThreads.add(key);
    } else if (status.type === "systemError") {
      this.uncertainThreads.add(key);
    } else if (status.type !== "idle" && status.type !== "notLoaded") {
      this.uncertainThreads.add(key);
    }
  }

  noteAgentActivity() {
    this.lastAgentActivityAt = this.now();
    this.activitySequence += 1;
    this.changed(true);
  }

  changed(agentActivity) {
    this.onChange({ agentActivity, snapshot: this.snapshot() });
  }

  markFault(message) {
    this.protocolFault ||= message;
    this.changed(false);
  }

  snapshot() {
    return {
      ready: this.ready,
      protocolFault: this.protocolFault,
      activeCount: this.pendingStarts.size + this.activeTurns.size + this.activeThreads.size,
      uncertainCount: this.uncertainThreads.size + this.pendingThreadStatuses.size,
      activitySequence: this.activitySequence,
      lastAgentActivityAt: this.lastAgentActivityAt,
    };
  }
}

module.exports = { MAX_LINE_BYTES, ProtocolMonitor };
