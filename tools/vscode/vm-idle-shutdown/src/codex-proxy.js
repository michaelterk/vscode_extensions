#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { ACTIVITY_STATE_VERSION, HEARTBEAT_INTERVAL_MS } = require("./constants");
const { ProtocolMonitor } = require("./protocol-monitor");
const { currentIntentId, publishInhibitorSync } = require("./shutdown-intent");

function atomicWriteJson(filePath, value) {
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  fs.renameSync(temporaryPath, filePath);
}

function isAppServer(args) {
  const index = args.indexOf("app-server");
  if (index < 0) {
    return false;
  }
  const command = args[index + 1];
  return !command || command.startsWith("-");
}

function createInhibitorPublisher({ stateDirectory, currentIntent, publishInhibitor, onFault }) {
  let writeFailed = false;
  return () => {
    if (writeFailed || !stateDirectory || !currentIntent(stateDirectory)) return;
    try {
      publishInhibitor(stateDirectory, "Codex activity");
    } catch (error) {
      writeFailed = true;
      onFault(`Shutdown inhibitor could not be published: ${error.message}`);
    }
  };
}

function main() {
  const executable = process.env.VM_IDLE_SHUTDOWN_REAL_CODEX;
  const stateDirectory = process.env.VM_IDLE_SHUTDOWN_PROXY_STATE_DIR;
  if (!executable) {
    process.stderr.write("VM Idle Shutdown proxy: real Codex executable is not configured.\n");
    process.exitCode = 126;
    return;
  }

  const args = process.argv.slice(2);
  const monitored = isAppServer(args) && Boolean(stateDirectory);
  if (monitored) {
    fs.mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
  }

  const child = spawn(executable, args, {
    env: process.env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  const statePath = monitored ? path.join(stateDirectory, `proxy-${process.pid}.json`) : null;
  const instanceId = randomUUID();
  let stateWriteFailed = false;
  let deferredStateWrite = null;
  let lastSafetyKey = null;
  const monitor = new ProtocolMonitor({
    onChange: ({ agentActivity, snapshot }) => monitorChanged(agentActivity, snapshot),
  });
  const publishIntentInhibitor = createInhibitorPublisher({
    stateDirectory,
    currentIntent: currentIntentId,
    publishInhibitor: publishInhibitorSync,
    onFault: (message) => monitor.markFault(message),
  });

  function monitorChanged(agentActivity, snapshot) {
    publishIntentInhibitor();
    const safetyKey = [
      snapshot.ready,
      snapshot.protocolFault,
      snapshot.activeCount,
      snapshot.uncertainCount,
    ].join(":");
    if (safetyKey !== lastSafetyKey) {
      lastSafetyKey = safetyKey;
      writeState();
      return;
    }
    if (!deferredStateWrite) {
      deferredStateWrite = setTimeout(() => {
        deferredStateWrite = null;
        writeState();
      }, 250);
    }
  }

  function writeState({ running = true } = {}) {
    if (!statePath || stateWriteFailed) {
      return;
    }
    try {
      atomicWriteJson(statePath, {
        version: ACTIVITY_STATE_VERSION,
        instanceId,
        proxyPid: process.pid,
        codexPid: child.pid || null,
        heartbeatAt: Date.now(),
        shutdownIntentId: currentIntentId(stateDirectory),
        running,
        ...monitor.snapshot(),
      });
    } catch (error) {
      stateWriteFailed = true;
      process.stderr.write(`VM Idle Shutdown proxy state failed: ${error.message}\n`);
    }
  }

  if (monitored) {
    writeState();
  }
  const heartbeat = monitored ? setInterval(writeState, HEARTBEAT_INTERVAL_MS) : null;

  process.stdin.on("data", (chunk) => {
    if (monitored) {
      monitor.acceptClientChunk(chunk);
    }
    if (!child.stdin.write(chunk)) {
      process.stdin.pause();
    }
  });
  child.stdout.on("data", (chunk) => {
    if (monitored) {
      monitor.acceptServerChunk(chunk);
    }
    if (!process.stdout.write(chunk)) {
      child.stdout.pause();
    }
  });
  process.stdin.on("end", () => child.stdin.end());
  child.stdin.on("drain", () => process.stdin.resume());
  child.stdout.on("end", () => process.stdout.write(""));
  process.stdout.on("drain", () => child.stdout.resume());
  child.stdin.on("error", (error) => {
    if (error?.code !== "EPIPE") {
      monitor.markFault(`Codex stdin failed: ${error.message}`);
    }
  });
  child.stderr.pipe(process.stderr);

  child.once("error", (error) => {
    if (heartbeat) {
      clearInterval(heartbeat);
    }
    clearTimeout(deferredStateWrite);
    monitor.markFault(`Codex process failed: ${error.message}`);
    writeState({ running: false });
    process.exitCode = 1;
    process.stdin.pause();
  });
  child.once("close", (code, signal) => {
    if (heartbeat) {
      clearInterval(heartbeat);
    }
    clearTimeout(deferredStateWrite);
    if (monitored) {
      monitor.finish();
      writeState({ running: false });
    }
    process.exitCode = Number.isInteger(code) ? code : signal ? 1 : 0;
    process.stdin.pause();
  });

  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      if (child.pid) {
        child.kill(signal);
      }
    });
  }
}

if (require.main === module) {
  main();
}

module.exports = { createInhibitorPublisher, isAppServer };
