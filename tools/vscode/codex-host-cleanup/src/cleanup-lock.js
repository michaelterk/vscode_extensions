"use strict";

const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const { spawn } = require("node:child_process");

const PYTHON_PATH = "/usr/bin/python3";
const HELPER_PATH = path.join(__dirname, "lease-lock.py");
const OPERATION_TIMEOUT_MS = 2_000;

function perUserLockPath({
  fsImpl = fs,
  uid = typeof process.getuid === "function" ? process.getuid() : null,
} = {}) {
  if (!Number.isInteger(uid)) throw new Error("A numeric Linux user ID is required");
  const runtimeRoot = `/run/user/${uid}`;
  try {
    const stat = fsImpl.statSync(runtimeRoot);
    if (stat.isDirectory() && stat.uid === uid) {
      return path.join(runtimeRoot, "codex-host-cleanup", "cleanup.lock");
    }
    throw new Error("The per-user runtime directory is not secure");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  return path.join("/tmp", `codex-host-cleanup-${uid}`, "cleanup.lock");
}

function validateLeaseDirectory(directory, { fsImpl = fs } = {}) {
  fsImpl.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const entry = fsImpl.lstatSync(directory);
  const uid = typeof process.getuid === "function" ? process.getuid() : entry.uid;
  if (entry.isSymbolicLink() || !entry.isDirectory() || entry.uid !== uid || (entry.mode & 0o077) !== 0) {
    throw new Error("The safety lease directory is not secure");
  }
}

async function checkPlatformSupport({
  spawnImpl = spawn,
  pythonPath = PYTHON_PATH,
  helperPath = HELPER_PATH,
  timeoutMs = OPERATION_TIMEOUT_MS,
} = {}) {
  return new Promise(resolve => {
    let child;
    try {
      child = spawnImpl(pythonPath, [helperPath, "--check"], { stdio: "ignore" });
    } catch {
      resolve(false);
      return;
    }
    let settled = false;
    const finish = supported => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(supported);
    };
    child.once("error", () => finish(false));
    child.once("exit", (code, signal) => finish(code === 0 && signal === null));
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      finish(false);
    }, timeoutMs);
  });
}

function codedError(code, message = "Stable process signaling failed") {
  const error = new Error(message);
  error.code = code;
  return error;
}

function responseError(reason) {
  if (reason === "target-changed") return codedError("ESTALE");
  if (reason === "permission-denied") return codedError("EPERM");
  if (reason === "process-exited") return codedError("ESRCH");
  if (reason === "platform-prerequisite-unavailable") return codedError("EPIDFD");
  return codedError("ELEASE", "The safety lease helper failed");
}

class LineProtocol {
  constructor(child, timeoutMs) {
    this.child = child;
    this.timeoutMs = timeoutMs;
    this.lines = [];
    this.waiter = null;
    this.failure = null;
    this.exitError = null;
    this.stdoutClosed = false;
    this.reader = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    this.reader.on("line", line => this.#acceptLine(line));
    this.reader.once("close", () => {
      this.stdoutClosed = true;
      if (this.exitError) this.#fail(this.exitError);
    });
    child.stdin.on("error", error => this.#fail(error));
    child.once("error", error => this.#fail(error));
    child.once("exit", (code, signal) => {
      const error = new Error("The safety lease helper exited");
      error.exitCode = code;
      error.exitSignal = signal;
      this.exitError = error;
      if (this.stdoutClosed) this.#fail(error);
    });
  }

  #acceptLine(line) {
    if (this.failure) return;
    if (this.waiter) {
      const waiter = this.waiter;
      this.waiter = null;
      clearTimeout(waiter.timer);
      waiter.resolve(line);
    } else {
      this.lines.push(line);
    }
  }

  #fail(error) {
    if (!this.failure) this.failure = error;
    if (!this.waiter) return;
    const waiter = this.waiter;
    this.waiter = null;
    clearTimeout(waiter.timer);
    waiter.reject(this.failure);
  }

  nextLine() {
    if (this.failure) return Promise.reject(this.failure);
    if (this.lines.length) return Promise.resolve(this.lines.shift());
    if (this.waiter) return Promise.reject(new Error("Concurrent helper protocol reads are not allowed"));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.waiter) return;
        const error = new Error("The safety lease helper timed out");
        error.code = "ETIMEDOUT";
        this.#fail(error);
        try {
          if (this.child.exitCode === null && this.child.signalCode === null) {
            this.child.kill("SIGTERM");
          }
        } catch {}
      }, this.timeoutMs);
      this.waiter = { resolve, reject, timer };
    });
  }

  async request(value) {
    if (this.failure) throw this.failure;
    const response = this.nextLine();
    try {
      await new Promise((resolve, reject) => {
        this.child.stdin.write(`${JSON.stringify(value)}\n`, error => (
          error ? reject(error) : resolve()
        ));
      });
    } catch (error) {
      this.#fail(error);
      await response.catch(() => {});
      throw error;
    }
    return response;
  }

  close() {
    this.reader.close();
  }
}

function exitOutcome(child) {
  return new Promise(resolve => {
    child.once("error", error => resolve({ code: null, signal: null, error }));
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
}

async function stopHelper(child, outcome) {
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  await Promise.race([
    outcome,
    new Promise(resolve => setTimeout(resolve, OPERATION_TIMEOUT_MS)),
  ]);
}

function parseResponse(line) {
  try {
    const response = JSON.parse(line);
    if (response && typeof response.status === "string") return response;
  } catch {}
  throw codedError("ELEASE", "The safety lease helper returned an invalid response");
}

function acquiredLease(child, protocol, outcome) {
  let releasePromise;
  let operation = Promise.resolve();

  async function request(value) {
    const run = async () => parseResponse(await protocol.request(value));
    const result = operation.then(run, run);
    operation = result.catch(() => {});
    return result;
  }

  async function cancelPreparedSignal() {
    try { await request({ operation: "cancel" }); } catch {}
  }

  return {
    status: "acquired",
    async signal(identity, revalidate) {
      let response;
      try {
        response = await request({
          operation: "prepare",
          pid: identity.pid,
          startTimeTicks: identity.startTimeTicks,
        });
      } catch (error) {
        throw codedError("ELEASE", error.message);
      }
      if (response.status !== "prepared") throw responseError(response.reason);

      let current;
      try {
        current = await revalidate();
      } catch (error) {
        await cancelPreparedSignal();
        throw error;
      }
      if (!current) {
        await cancelPreparedSignal();
        throw codedError("ESTALE");
      }

      try {
        response = await request({ operation: "commit" });
      } catch (error) {
        throw codedError("ELEASE", error.message);
      }
      if (response.status !== "signaled") throw responseError(response.reason);
      return current;
    },
    release() {
      if (releasePromise) return releasePromise;
      releasePromise = (async () => {
        if (child.exitCode !== null || child.signalCode !== null) {
          return { status: "error", reason: "lease-lost" };
        }
        try {
          const response = parseResponse(await protocol.request({ operation: "release" }));
          const exited = await Promise.race([
            outcome,
            new Promise(resolve => setTimeout(
              () => resolve({ timeout: true }),
              OPERATION_TIMEOUT_MS,
            )),
          ]);
          if (exited.timeout) await stopHelper(child, outcome);
          protocol.close();
          return response.status === "released"
            && !exited.timeout
            && exited.code === 0
            && exited.signal === null
            ? { status: "released" }
            : { status: "error", reason: "lease-release-failed" };
        } catch {
          await stopHelper(child, outcome);
          protocol.close();
          return { status: "error", reason: "lease-release-failed" };
        }
      })();
      return releasePromise;
    },
  };
}

class CleanupLock {
  constructor({
    lockPath,
    fsImpl = fs,
    spawnImpl = spawn,
    pythonPath = PYTHON_PATH,
    helperPath = HELPER_PATH,
    operationTimeoutMs = OPERATION_TIMEOUT_MS,
  }) {
    this.lockPath = lockPath;
    this.fsImpl = fsImpl;
    this.spawnImpl = spawnImpl;
    this.pythonPath = pythonPath;
    this.helperPath = helperPath;
    this.operationTimeoutMs = operationTimeoutMs;
  }

  async acquire() {
    try {
      validateLeaseDirectory(path.dirname(this.lockPath), this);
    } catch {
      return { status: "error", reason: "lease-directory-insecure" };
    }

    let child;
    try {
      child = this.spawnImpl(
        this.pythonPath,
        [this.helperPath, this.lockPath],
        { stdio: ["pipe", "pipe", "ignore"] },
      );
    } catch {
      return { status: "error", reason: "lease-helper-unavailable" };
    }
    const outcome = exitOutcome(child);
    const protocol = new LineProtocol(child, this.operationTimeoutMs);
    try {
      const ready = await protocol.nextLine();
      if (ready === "READY") return acquiredLease(child, protocol, outcome);
      await stopHelper(child, outcome);
      protocol.close();
      return { status: "error", reason: "lease-helper-failed" };
    } catch (error) {
      await stopHelper(child, outcome);
      protocol.close();
      if (error.exitCode === 2) return { status: "busy" };
      if (error.exitCode === 4) {
        return { status: "error", reason: "platform-prerequisite-unavailable" };
      }
      if (error.code === "ETIMEDOUT") return { status: "error", reason: "lease-helper-timeout" };
      if (Number.isInteger(error.exitCode)) return { status: "error", reason: "lease-helper-failed" };
      return { status: "error", reason: "lease-helper-unavailable" };
    }
  }
}

module.exports = {
  CleanupLock,
  HELPER_PATH,
  PYTHON_PATH,
  LineProtocol,
  acquiredLease,
  checkPlatformSupport,
  perUserLockPath,
  validateLeaseDirectory,
};
