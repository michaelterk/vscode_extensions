"use strict";

const { spawn } = require("node:child_process");

function validateShutdownCommand(value) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error("vmIdleShutdown.shutdownCommand must contain an executable.");
  }
  for (const part of value) {
    if (typeof part !== "string" || !part || part.includes("\0")) {
      throw new Error("Every shutdown command entry must be a non-empty string without null bytes.");
    }
  }
  return [...value];
}

class ShutdownCommand {
  constructor({ spawnProcess = spawn } = {}) {
    this.spawnProcess = spawnProcess;
  }

  run(command) {
    const [executable, ...args] = validateShutdownCommand(command);
    return new Promise((resolve, reject) => {
      const child = this.spawnProcess(executable, args, {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      let diagnostics = "";
      for (const stream of [child.stdout, child.stderr]) {
        stream?.setEncoding?.("utf8");
        stream?.on("data", chunk => { diagnostics = (diagnostics + chunk.toString()).slice(-8_192); });
      }
      child.once("error", error => reject(new Error(`Could not start ${executable}: ${error.message}`)));
      // close follows exit and drains stderr, preserving the actual failure reason.
      child.once("close", (code, signal) => {
        if (code === 0) {
          resolve();
        } else {
          const reason = signal
            ? `Shutdown command ended with signal ${signal}.`
            : `Shutdown command exited with code ${code ?? "unknown"}.`;
          reject(new Error(`${reason} ${diagnostics.trim() || "The command provided no error output."}`));
        }
      });
    });
  }
}

module.exports = { ShutdownCommand, validateShutdownCommand };
