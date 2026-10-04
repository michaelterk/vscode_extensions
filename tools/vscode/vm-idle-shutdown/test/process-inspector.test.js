"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { ProcessInspector, parseStat } = require("../src/process-inspector");

test("parses Linux process stat records with spaces in command names", () => {
  assert.deepEqual(parseStat("123 (command name) S 45 0 0 0"), {
    pid: 123,
    command: "command name",
    state: "S",
    parentPid: 45,
  });
  assert.equal(parseStat("invalid"), null);
});

test("finds unmonitored Codex and terminal descendants", async () => {
  const inspector = new ProcessInspector();
  inspector.readProcessTable = async () => new Map([
    [10, { pid: 10, parentPid: 1, command: "bash", state: "S" }],
    [11, { pid: 11, parentPid: 10, command: "python", state: "S" }],
    [20, { pid: 20, parentPid: 1, command: "codex", state: "S" }],
    [21, { pid: 21, parentPid: 1, command: "codex-linux-x86", state: "S" }],
    [22, {
      pid: 22,
      parentPid: 1,
      command: "node",
      commandArguments: ["node", "/opt/codex-agent.js"],
      state: "S",
    }],
    [30, {
      pid: 30,
      parentPid: 1,
      command: "node",
      commandArguments: ["node", "/storage/codex-proxy.js"],
      state: "S",
    }],
  ]);
  const result = await inspector.inspect({
    knownCodexPids: new Set([20]),
    knownRelayPids: new Set([30]),
    terminalRootPids: new Set([10]),
  });
  assert.deepEqual(result.unknownCodexPids, [21, 22]);
  assert.deepEqual(result.invalidKnownCodexPids, []);
  assert.deepEqual(result.invalidKnownRelayPids, []);
  assert.deepEqual(result.busyTerminalPids, [10]);
  assert.equal(result.error, null);
});

test("accepts an idle known shell and blocks an unverifiable root", async () => {
  const inspector = new ProcessInspector();
  inspector.readProcessTable = async () => new Map([
    [10, { pid: 10, parentPid: 1, command: "zsh", state: "S" }],
  ]);
  const result = await inspector.inspect({ terminalRootPids: new Set([10, 99]) });
  assert.deepEqual(result.busyTerminalPids, [99]);
});

test("blocks a claimed relay pid that is not the installed relay process", async () => {
  const inspector = new ProcessInspector();
  inspector.readProcessTable = async () => new Map([
    [30, {
      pid: 30,
      parentPid: 1,
      command: "node",
      commandArguments: ["node", "/tmp/unrelated.js"],
      state: "S",
    }],
  ]);
  const result = await inspector.inspect({ knownRelayPids: new Set([30]) });
  assert.deepEqual(result.invalidKnownRelayPids, [30]);
});

test("does not treat a monitored Codex descendant as a separate client", async () => {
  const inspector = new ProcessInspector();
  inspector.readProcessTable = async () => new Map([
    [20, { pid: 20, parentPid: 1, command: "codex", state: "S" }],
    [21, { pid: 21, parentPid: 20, command: "codex-code-mode", state: "S" }],
    [22, { pid: 22, parentPid: 21, command: "codex-helper", state: "S" }],
  ]);
  const result = await inspector.inspect({ knownCodexPids: new Set([20]) });
  assert.deepEqual(result.unknownCodexPids, []);
});
