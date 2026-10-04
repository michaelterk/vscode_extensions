"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { ShutdownSequence } = require("../src/shutdown-sequence");

function fixture({ snapshots, shutdownRun = async () => {} }) {
  let released = 0;
  let cleared = 0;
  const output = [];
  const configuration = { enabled: true, shutdownMode: "graceful", shutdownCommand: ["shutdown"] };
  const activityStore = {
    tryAcquireShutdownLock: async () => true,
    beginShutdownIntent: async () => "intent-1",
    hasShutdownInhibitor: () => false,
    shutdownIntentMatches: () => true,
    clearShutdownIntent: async () => { cleared += 1; },
    releaseShutdownLock: async () => { released += 1; },
  };
  const sequence = new ShutdownSequence({
    vscode: { window: { showErrorMessage: async () => {} } },
    activityStore,
    shutdownCommand: { run: shutdownRun },
    presenter: {
      showConfirming() {},
      showError() {},
    },
    output: { appendLine: (message) => output.push(message) },
    collectSafety: async () => snapshots.shift() || { blockers: [], activityToken: "stable" },
    configuration: () => configuration,
    onReset() {},
    now: () => 10,
    finalConfirmationDelayMs: 0,
    shutdownIntentAckDelayMs: 0,
  });
  sequence.countdown = {
    startedAt: 10,
    deadline: 20,
    activityToken: "stable",
    timer: null,
    statusTimer: null,
  };
  return { sequence, output, released: () => released, cleared: () => cleared };
}

test("final confirmation cancels when activity appears between samples", async () => {
  let shutdownCalls = 0;
  const { sequence, released, cleared, output } = fixture({
    snapshots: [
      { blockers: [], activityToken: "stable" },
      { blockers: [], activityToken: "changed" },
    ],
    shutdownRun: async () => { shutdownCalls += 1; },
  });
  await sequence.execute(10);
  assert.equal(shutdownCalls, 0);
  assert.equal(released(), 1);
  assert.equal(cleared(), 1);
  assert(output.some((message) => message.includes("detected activity")));
});

test("executes only after two clean final samples", async () => {
  let shutdownCalls = 0;
  const { sequence, released, cleared } = fixture({
    snapshots: [
      { blockers: [], activityToken: "stable" },
      { blockers: [], activityToken: "stable" },
    ],
    shutdownRun: async () => { shutdownCalls += 1; },
  });
  await sequence.execute(10);
  assert.equal(shutdownCalls, 1);
  assert.equal(sequence.shutdownIssued, true);
  assert.equal(released(), 0);
  assert.equal(cleared(), 0);
});

test("activity callback cancels an in-flight final confirmation", async () => {
  let shutdownCalls = 0;
  const { sequence, released } = fixture({
    snapshots: [
      { blockers: [], activityToken: "stable" },
      { blockers: [], activityToken: "stable" },
    ],
    shutdownRun: async () => { shutdownCalls += 1; },
  });
  const execution = sequence.execute(10);
  sequence.cancel("new input arrived");
  await execution;
  assert.equal(shutdownCalls, 0);
  assert.equal(released(), 1);
});

test("immediate mode skips activity sampling and executes once", async () => {
  let shutdownCalls = 0;
  const { sequence } = fixture({
    snapshots: [],
    shutdownRun: async () => { shutdownCalls += 1; },
  });
  sequence.countdown = null;
  sequence.configuration = () => ({
    enabled: true,
    shutdownMode: "immediate",
    shutdownCommand: ["shutdown"],
  });
  sequence.startImmediate();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(shutdownCalls, 1);
  assert.equal(sequence.shutdownIssued, true);
});

for (const mode of ["immediate", "graceful"]) {
  test(`${mode} shutdown arms the local guard before power-off and leaves it armed`, async () => {
    const calls = [];
    const { sequence } = fixture({ snapshots: [], shutdownRun: async () => calls.push("shutdown") });
    sequence.reconnectGuard = { arm: async () => calls.push("arm"), cancel: async () => calls.push("cancel") };
    sequence.configuration = () => ({ enabled: true, shutdownMode: mode, shutdownCommand: ["shutdown"] });
    if (mode === "immediate") await sequence.executeImmediate();
    else await sequence.execute(10);
    assert.deepEqual(calls, ["arm", "shutdown"]);
  });

  test(`${mode} shutdown refuses to proceed without the local guard`, async () => {
    let runs = 0;
    const { sequence } = fixture({ snapshots: [], shutdownRun: async () => { runs += 1; } });
    sequence.reconnectGuard = { arm: async () => { throw new Error("client unavailable"); }, cancel: async () => {} };
    sequence.configuration = () => ({ enabled: true, shutdownMode: mode, shutdownCommand: ["shutdown"] });
    if (mode === "immediate") await sequence.executeImmediate();
    else await sequence.execute(10);
    assert.equal(runs, 0);
    assert.equal(sequence.failure, "client unavailable");
  });

  test(`${mode} shutdown failure clears only its shutdown guard`, async () => {
    const calls = [];
    const { sequence } = fixture({ snapshots: [], shutdownRun: async () => { throw new Error("shutdown denied"); } });
    sequence.reconnectGuard = { arm: async () => calls.push("arm"), cancel: async () => calls.push("cancel") };
    sequence.configuration = () => ({ enabled: true, shutdownMode: mode, shutdownCommand: ["shutdown"] });
    if (mode === "immediate") await sequence.executeImmediate();
    else await sequence.execute(10);
    assert.deepEqual(calls, ["arm", "cancel"]);
  });
}

test("graceful activity during guard setup still cancels power-off", async () => {
  let inhibited = false;
  let runs = 0;
  let cleared = false;
  const { sequence } = fixture({ snapshots: [], shutdownRun: async () => { runs += 1; } });
  sequence.activityStore.hasShutdownInhibitor = () => inhibited;
  sequence.reconnectGuard = { arm: async () => { inhibited = true; }, cancel: async () => { cleared = true; } };
  await sequence.execute(10);
  assert.equal(runs, 0);
  assert.equal(cleared, true);
});

for (const mode of ["immediate", "graceful"]) {
  test(`${mode} clears an aborted guard before waiting for notification dismissal`, async () => {
    const calls = [];
    const { sequence } = fixture({ snapshots: [], shutdownRun: async () => { throw new Error("denied"); } });
    sequence.reconnectGuard = { arm: async () => calls.push("arm"), cancel: async () => calls.push("cancel") };
    sequence.configuration = () => ({ enabled: true, shutdownMode: mode, shutdownCommand: ["shutdown"] });
    let dismiss;
    const notification = new Promise(resolve => { dismiss = resolve; });
    sequence.vscode.window.showErrorMessage = () => notification;
    const executing = mode === "immediate" ? sequence.executeImmediate() : sequence.execute(10);
    for (let i = 0; i < 20 && !calls.includes("cancel"); i += 1) await new Promise(resolve => setTimeout(resolve, 1));
    assert.deepEqual(calls, ["arm", "cancel"]);
    dismiss();
    await executing;
    assert.deepEqual(calls, ["arm", "cancel"]);
  });
}
