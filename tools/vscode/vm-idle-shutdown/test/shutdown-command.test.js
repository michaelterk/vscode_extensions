"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");
const { ShutdownCommand, validateShutdownCommand } = require("../src/shutdown-command");

test("validates a direct executable and argument array", () => {
  assert.deepEqual(validateShutdownCommand(["sudo", "-n", "shutdown", "-h", "now"]), [
    "sudo", "-n", "shutdown", "-h", "now",
  ]);
  assert.throws(() => validateShutdownCommand([]), /must contain an executable/);
  assert.throws(() => validateShutdownCommand(["shutdown", ""]), /non-empty string/);
});

test("executes without a shell", async () => {
  let invocation;
  const executor = new ShutdownCommand({
    spawnProcess(executable, args, options) {
      invocation = { executable, args, options };
      const child = new EventEmitter();
      queueMicrotask(() => child.emit("exit", 0, null));
      return child;
    },
  });
  await executor.run(["shutdown", "-h", "now"]);
  assert.deepEqual(invocation, {
    executable: "shutdown",
    args: ["-h", "now"],
    options: { stdio: "ignore", windowsHide: true },
  });
});

test("rejects a failed shutdown command", async () => {
  const executor = new ShutdownCommand({
    spawnProcess() {
      const child = new EventEmitter();
      queueMicrotask(() => child.emit("exit", 1, null));
      return child;
    },
  });
  await assert.rejects(executor.run(["shutdown"]), /exited with code 1/);
});
