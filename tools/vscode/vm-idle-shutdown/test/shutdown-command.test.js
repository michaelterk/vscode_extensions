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
      queueMicrotask(() => child.emit("close", 0, null));
      return child;
    },
  });
  await executor.run(["shutdown", "-h", "now"]);
  assert.deepEqual(invocation, {
    executable: "shutdown",
    args: ["-h", "now"],
    options: { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
  });
});

test("rejects a failed shutdown command", async () => {
  const executor = new ShutdownCommand({
    spawnProcess() {
      const child = new EventEmitter();
      queueMicrotask(() => child.emit("close", 1, null));
      return child;
    },
  });
  await assert.rejects(executor.run(["shutdown"]), /exited with code 1/);
});

test("failure drains stderr after exit and retains the sudo reason", async () => {
  const executor = new ShutdownCommand({ spawnProcess() {
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    queueMicrotask(() => {
      child.emit("exit", 1);
      child.stderr.emit("data", Buffer.from("sudo: a password is required\n"));
      child.emit("close", 1);
    });
    return child;
  } });
  await assert.rejects(executor.run(["sudo"]), /exited with code 1\. sudo: a password is required/);
});
test("missing executable explains the launch failure", async () => {
  const executor = new ShutdownCommand({ spawnProcess() {
    const child = new EventEmitter();
    queueMicrotask(() => child.emit("error", new Error("spawn /missing ENOENT")));
    return child;
  } });
  await assert.rejects(executor.run(["/missing"]), /Could not start \/missing: spawn \/missing ENOENT/);
});
test("stderr is bounded and signal is identified", async () => {
  const executor = new ShutdownCommand({ spawnProcess() {
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    queueMicrotask(() => {
      child.stderr.emit("data", "x".repeat(20000) + "permission denied");
      child.emit("close", null, "SIGTERM");
    });
    return child;
  } });
  await assert.rejects(executor.run(["shutdown"]), error =>
    error.message.includes("SIGTERM") && error.message.endsWith("permission denied") && error.message.length < 8300);
});

test("custom commands that explain failures on stdout retain that reason", async () => {
  const executor = new ShutdownCommand({ spawnProcess() {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    queueMicrotask(() => {
      child.stdout.emit("data", "Power-off blocked by an active inhibitor");
      child.emit("close", 1);
    });
    return child;
  } });
  await assert.rejects(executor.run(["custom-shutdown"]), /blocked by an active inhibitor/);
});
