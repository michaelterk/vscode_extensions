"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const {
  inspectProxyRecord,
  inspectWindowRecord,
  processIdFromName,
  validateProxyRecord,
  validateWindowRecord,
} = require("./activity-records");
const { ProcessInspector, isProcessAlive } = require("./process-inspector");
const {
  INTENT_FILE,
  currentIntentId,
  hasInhibitorSync,
  inhibitorPrefix,
  intentMatchesSync,
  publishInhibitorSync,
  readIntentStateSync,
} = require("./shutdown-intent");
const {
  ACTIVITY_STATE_VERSION,
  HEARTBEAT_STALE_MS,
  MAX_FUTURE_SKEW_MS,
} = require("./constants");
let writeSequence = 0;
const COUNTDOWN_FILE = "countdown.json";
const COUNTDOWN_STATE_VERSION = 1;

async function atomicWriteJson(filePath, value) {
  const temporaryPath = `${filePath}.${process.pid}.${writeSequence++}.tmp`;
  await fs.writeFile(temporaryPath, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  await fs.rename(temporaryPath, filePath);
}

class ActivityStore {
  constructor({
    directory,
    now = () => Date.now(),
    processAlive = isProcessAlive,
    processInspector,
  }) {
    this.directory = directory;
    this.now = now;
    this.processAlive = processAlive;
    this.processInspector = processInspector || new ProcessInspector();
  }

  async initialize() {
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    const details = await fs.lstat(this.directory);
    if (!details.isDirectory() || details.isSymbolicLink()) {
      throw new Error("The activity coordinator path is not a private directory.");
    }
    if (typeof process.getuid === "function" && details.uid !== process.getuid()) {
      throw new Error("The activity coordinator directory is owned by another user.");
    }
    if ((details.mode & 0o077) !== 0) {
      await fs.chmod(this.directory, 0o700);
    }
  }

  countdownPath() {
    return path.join(this.directory, COUNTDOWN_FILE);
  }

  async readCountdownDeadline() {
    let record;
    try {
      record = JSON.parse(await fs.readFile(this.countdownPath(), "utf8"));
    } catch (error) {
      if (error?.code === "ENOENT") return null;
      throw new Error(`The shutdown countdown state is unreadable: ${error.message}`);
    }
    if (
      !record
      || record.version !== COUNTDOWN_STATE_VERSION
      || !Number.isInteger(record.deadline)
      || record.deadline <= 0
    ) {
      throw new Error("The shutdown countdown state is invalid.");
    }
    return record.deadline;
  }

  async ensureCountdownDeadline(durationMs) {
    const existing = await this.readCountdownDeadline();
    if (existing !== null) return existing;
    const deadline = this.now() + durationMs;
    const record = `${JSON.stringify({
      version: COUNTDOWN_STATE_VERSION,
      deadline,
    })}\n`;
    try {
      await fs.writeFile(this.countdownPath(), record, { flag: "wx", mode: 0o600 });
      return deadline;
    } catch (error) {
      if (error?.code !== "EEXIST") {
        throw new Error(`The shutdown countdown could not be started: ${error.message}`);
      }
      return this.readCountdownDeadline();
    }
  }

  async resetCountdownDeadline(durationMs) {
    const deadline = this.now() + durationMs;
    await atomicWriteJson(this.countdownPath(), {
      version: COUNTDOWN_STATE_VERSION,
      deadline,
    });
    return deadline;
  }

  windowPath(instanceId) {
    return path.join(this.directory, `window-${process.pid}-${instanceId}.json`);
  }

  async writeWindow(instanceId, state) {
    await atomicWriteJson(this.windowPath(instanceId), {
      version: ACTIVITY_STATE_VERSION,
      pid: process.pid,
      heartbeatAt: this.now(),
      shutdownIntentId: currentIntentId(this.directory),
      ...state,
    });
  }

  publishShutdownInhibitor(reason) {
    try {
      return publishInhibitorSync(this.directory, reason);
    } catch {
      return false;
    }
  }

  hasShutdownInhibitor(intentId) {
    return hasInhibitorSync(this.directory, intentId);
  }

  shutdownIntentMatches(intentId) {
    return intentMatchesSync(this.directory, intentId);
  }

  async beginShutdownIntent() {
    const intent = { id: randomUUID(), ownerPid: process.pid, createdAt: this.now() };
    await atomicWriteJson(path.join(this.directory, INTENT_FILE), intent);
    return intent.id;
  }

  async clearShutdownIntent(intentId) {
    const entries = await fs.readdir(this.directory).catch(() => []);
    const targets = entries.filter((name) => name === INTENT_FILE || name.startsWith(inhibitorPrefix(intentId)));
    await Promise.all(targets.map((name) => fs.unlink(path.join(this.directory, name)).catch((error) => {
      if (error?.code !== "ENOENT") throw error;
    })));
  }

  async removeWindow(instanceId) {
    await fs.unlink(this.windowPath(instanceId)).catch((error) => {
      if (error?.code !== "ENOENT") {
        throw error;
      }
    });
  }

  async tryAcquireShutdownLock() {
    const lockPath = path.join(this.directory, "shutdown.lock");
    const value = `${JSON.stringify({ pid: process.pid, createdAt: this.now() })}\n`;
    try {
      await fs.writeFile(lockPath, value, { flag: "wx", mode: 0o600 });
      return true;
    } catch (error) {
      if (error?.code !== "EEXIST") {
        throw error;
      }
    }

    let ownerPid = null;
    try {
      ownerPid = Number(JSON.parse(await fs.readFile(lockPath, "utf8")).pid);
    } catch {
      return false;
    }
    if (this.processAlive(ownerPid)) {
      return false;
    }
    // Never reclaim automatically: unlink-and-recreate allows two windows to
    // believe they own the lock. Runtime directories are cleared on reboot.
    return false;
  }

  async releaseShutdownLock() {
    const lockPath = path.join(this.directory, "shutdown.lock");
    try {
      const record = JSON.parse(await fs.readFile(lockPath, "utf8"));
      if (Number(record.pid) === process.pid) {
        await fs.unlink(lockPath);
      }
    } catch (error) {
      if (error?.code !== "ENOENT") {
        throw error;
      }
    }
  }

  async inspect({ expectedIntentId = null, requireHealthyProxy, requiredHealthyProxyCount } = {}) {
    const blockers = [];
    const codexBlockers = [];
    const knownCodexPids = new Set();
    const knownRelayPids = new Set();
    const terminalRootPids = new Set();
    const activityParts = [];
    const requiredRelays = requiredHealthyProxyCount
      ?? (requireHealthyProxy === false ? 0 : 1);
    let latestActivityAt = 0;
    let healthyProxyCount = 0;
    const intentState = readIntentStateSync(this.directory);
    const intentId = intentState.record?.id || null;
    if (intentState.present && !intentState.record) {
      blockers.push("Shutdown intent state is malformed or unreadable.");
    }
    if (expectedIntentId && !intentMatchesSync(this.directory, expectedIntentId)) {
      blockers.push("Shutdown intent changed or disappeared during confirmation.");
    }
    let entries;
    try {
      entries = await fs.readdir(this.directory, { withFileTypes: true });
    } catch (error) {
      return {
        blockers: [`Activity state is unavailable: ${error.message}`],
        codexBlockers: [`Activity state is unavailable: ${error.message}`],
        activityToken: null,
        latestActivityAt,
        healthyProxyCount,
        processVerificationError: error.message,
        unknownCodexPids: [],
      };
    }

    for (const entry of entries) {
      if (!entry.isFile() || !/^(window|proxy)-.*\.json$/.test(entry.name)) {
        continue;
      }
      const record = await this.readRecord(entry.name, blockers);
      if (!record) {
        continue;
      }
      if (entry.name.startsWith("window-")) {
        if (inspectWindowRecord({
          record,
          name: entry.name,
          now: this.now(),
          processAlive: this.processAlive,
          blockers,
          terminalRootPids,
        })) {
          if (intentId && record.shutdownIntentId !== intentId) {
            blockers.push(`VS Code activity monitor ${entry.name} has not acknowledged shutdown intent.`);
          }
          latestActivityAt = Math.max(latestActivityAt, record.lastHumanActivityAt);
          activityParts.push(`${entry.name}:${record.activitySequence}`);
        }
      } else {
        const result = inspectProxyRecord({
          record,
          name: entry.name,
          now: this.now(),
          processAlive: this.processAlive,
          blockers,
          codexBlockers,
        });
        if (result.valid) {
          if (intentId && record.shutdownIntentId !== intentId) {
            const message = `Codex relay ${entry.name} has not acknowledged shutdown intent.`;
            blockers.push(message);
            codexBlockers.push(message);
          }
          latestActivityAt = Math.max(latestActivityAt, record.lastAgentActivityAt);
          activityParts.push(`${entry.name}:${record.instanceId}:${record.activitySequence}`);
        }
        if (result.healthy) {
          healthyProxyCount += 1;
          knownCodexPids.add(record.codexPid);
          knownRelayPids.add(record.proxyPid);
        }
      }
    }

    if (healthyProxyCount < requiredRelays) {
      const message = `Expected ${requiredRelays} healthy Codex activity relay(s), but found ${healthyProxyCount}.`;
      blockers.push(message);
      codexBlockers.push(message);
    }

    const processResult = await this.processInspector.inspect({
      knownCodexPids,
      knownRelayPids,
      terminalRootPids,
    });
    if (processResult.error) {
      blockers.push(processResult.error);
      codexBlockers.push(processResult.error);
    }
    for (const pid of processResult.unknownCodexPids) {
      const message = `Unmonitored Codex process ${pid} is running.`;
      blockers.push(message);
      codexBlockers.push(message);
    }
    for (const pid of processResult.invalidKnownCodexPids || []) {
      const message = `Monitored Codex process ${pid} cannot be verified.`;
      blockers.push(message);
      codexBlockers.push(message);
    }
    for (const pid of processResult.invalidKnownRelayPids || []) {
      const message = `Codex relay process ${pid} cannot be verified.`;
      blockers.push(message);
      codexBlockers.push(message);
    }
    for (const pid of processResult.busyTerminalPids) {
      blockers.push(`Integrated terminal ${pid} is running a process.`);
    }
    const finalIntentState = readIntentStateSync(this.directory);
    if (expectedIntentId && (
      finalIntentState.record?.id !== expectedIntentId
      || finalIntentState.record?.ownerPid !== process.pid
    )) {
      blockers.push("Shutdown intent changed or disappeared during confirmation.");
    }
    if (intentId && hasInhibitorSync(this.directory, intentId)) {
      blockers.push("Activity was published after shutdown confirmation began.");
    }

    activityParts.sort();
    return {
      blockers,
      codexBlockers,
      activityToken: JSON.stringify(activityParts),
      latestActivityAt,
      healthyProxyCount,
      processVerificationError: processResult.error,
      unknownCodexPids: processResult.unknownCodexPids,
    };
  }

  async readRecord(name, blockers) {
    const filePath = path.join(this.directory, name);
    try {
      const raw = await fs.readFile(filePath, "utf8");
      return JSON.parse(raw);
    } catch (error) {
      let modifiedAt = this.now();
      try {
        modifiedAt = (await fs.stat(filePath)).mtimeMs;
      } catch {
        return null;
      }
      const pid = processIdFromName(name);
      if (this.now() - modifiedAt <= HEARTBEAT_STALE_MS || this.processAlive(pid)) {
        blockers.push(`Activity record ${name} cannot be verified.`);
      }
      return null;
    }
  }

}

module.exports = {
  ActivityStore,
  COUNTDOWN_FILE,
  COUNTDOWN_STATE_VERSION,
  HEARTBEAT_STALE_MS,
  MAX_FUTURE_SKEW_MS,
  atomicWriteJson,
  isProcessAlive,
  validateProxyRecord,
  validateWindowRecord,
};
