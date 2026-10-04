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
        stdio: "ignore",
        windowsHide: true,
      });
      child.once("error", reject);
      child.once("exit", (code, signal) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(
            signal
              ? `Shutdown command ended with signal ${signal}.`
              : `Shutdown command exited with code ${code ?? "unknown"}.`,
          ));
        }
      });
    });
  }
}

module.exports = { ShutdownCommand, validateShutdownCommand };
