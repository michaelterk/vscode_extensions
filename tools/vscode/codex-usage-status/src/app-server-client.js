"use strict";

const { spawn } = require("node:child_process");
const { EventEmitter } = require("node:events");
const readline = require("node:readline");

class AppServerClient extends EventEmitter {
  constructor({ executable, spawnProcess = spawn, logger = () => {}, requestTimeoutMs = 15_000 }) {
    super();
    this.executable = executable;
    this.spawnProcess = spawnProcess;
    this.logger = logger;
    this.requestTimeoutMs = requestTimeoutMs;
    this.nextRequestId = 1;
    this.pending = new Map();
    this.process = null;
    this.reader = null;
    this.stopping = false;
  }

  async start() {
    if (this.process) {
      return;
    }

    this.stopping = false;
    const child = this.spawnProcess(this.executable, ["app-server"], {
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.process = child;

    child.once("error", (error) => this.handleProcessFailure(error));
    child.once("exit", (code, signal) => this.handleProcessExit(code, signal));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      const message = String(chunk).trim();
      if (message) {
        this.logger(`App Server: ${message}`);
      }
    });

    this.reader = readline.createInterface({ input: child.stdout });
    this.reader.on("line", (line) => this.handleLine(line));

    try {
      await this.request("initialize", {
        clientInfo: {
          name: "codex_usage_status",
          title: "Codex Usage Status",
          version: "0.1.1",
        },
      });
      this.notify("initialized", {});
    } catch (error) {
      this.stop();
      throw error;
    }
  }

  request(method, params) {
    if (!this.process?.stdin?.writable) {
      return Promise.reject(new Error("Codex App Server is not running."));
    }

    const id = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex App Server request timed out: ${method}`));
      }, this.requestTimeoutMs);

      this.pending.set(id, { method, resolve, reject, timeout });
      try {
        this.send({ method, id, ...(params === undefined ? {} : { params }) });
      } catch (error) {
        clearTimeout(timeout);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  notify(method, params) {
    this.send({ method, ...(params === undefined ? {} : { params }) });
  }

  send(message) {
    if (!this.process?.stdin?.writable) {
      throw new Error("Codex App Server is not running.");
    }
    this.process.stdin.write(`${JSON.stringify(message)}\n`);
  }

  handleLine(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      this.logger("Ignored a non-JSON App Server message.");
      return;
    }

    if (Object.hasOwn(message, "id") && (Object.hasOwn(message, "result") || message.error)) {
      const pending = this.pending.get(message.id);
      if (!pending) {
        return;
      }
      clearTimeout(pending.timeout);
      this.pending.delete(message.id);
      if (message.error) {
        pending.reject(new Error(message.error.message || `App Server request failed: ${pending.method}`));
      } else {
        pending.resolve(message.result);
      }
      return;
    }

    if (message.method) {
      this.emit("notification", message);
    }
  }

  handleProcessFailure(error) {
    this.rejectPending(error);
    this.process = null;
    if (!this.stopping) {
      this.emit("exit", error);
    }
  }

  handleProcessExit(code, signal) {
    const detail = signal ? `signal ${signal}` : `code ${code ?? "unknown"}`;
    const error = new Error(`Codex App Server exited with ${detail}.`);
    this.rejectPending(error);
    this.process = null;
    if (!this.stopping) {
      this.emit("exit", error);
    }
  }

  rejectPending(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pending.clear();
  }

  stop() {
    this.stopping = true;
    this.reader?.close();
    this.reader = null;
    this.rejectPending(new Error("Codex App Server stopped."));
    if (this.process) {
      this.process.kill();
      this.process = null;
    }
  }
}

module.exports = { AppServerClient };
