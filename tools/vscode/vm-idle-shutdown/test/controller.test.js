"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { ShutdownController } = require("../src/controller");

function fixture({ blockers = [], inspectError = null, shutdownMode = "immediate", deadline = 61_000 } = {}) {
  const calls = [];
  let shutdownRuns = 0;
  const configuration = {
    enabled: true,
    countdownMinutes: 60,
    shutdownMode,
    checkIntervalSeconds: 5,
    shutdownCommand: ["shutdown", "-h", "now"],
  };
  const activityStore = {
    initialize: async () => calls.push("initialize"),
    readCountdownDeadline: async () => { calls.push("read-countdown"); return deadline; },
    ensureCountdownDeadline: async duration => {
      calls.push(["ensure-countdown", duration]);
      deadline ??= 1_000 + duration;
      return deadline;
    },
    resetCountdownDeadline: async duration => {
      calls.push(["reset-countdown", duration]);
      deadline = 1_000 + duration;
      return deadline;
    },
    tryAcquireShutdownLock: async () => true,
    releaseShutdownLock: async () => {},
    writeWindow: async () => calls.push("heartbeat"),
    inspect: async options => {
      calls.push(["inspect", options]);
      if (inspectError) throw inspectError;
      return {
        blockers,
        codexBlockers: [],
        activityToken: "stable",
        healthyProxyCount: 1,
        processVerificationError: null,
        unknownCodexPids: [],
      };
    },
    publishShutdownInhibitor: reason => calls.push(["inhibit", reason]),
    removeWindow: async () => calls.push("remove-window"),
  };
  const humanActivity = {
    start: () => calls.push("human-start"),
    snapshot: () => ({ activitySequence: 1 }),
    recordActivity: () => calls.push("human-activity"),
    dispose: () => calls.push("human-dispose"),
  };
  const codexSetup = {
    refreshRelayFiles: async () => true,
    activateCodexClients: async () => calls.push("activate-clients"),
    removeUnusedRelayOverrides: async () => calls.push("remove-relays"),
    expectedRelayCount: () => 1,
    isConfigured: () => true,
  };
  const presenter = {
    showDisabled: () => calls.push("show-disabled"),
    showScheduled: value => calls.push(["show-scheduled", value]),
    showWaiting: message => calls.push(["show-waiting", message]),
    showCountdown: value => calls.push(["show-countdown", value]),
    showConfirming: message => calls.push(["show-confirming", message]),
    showError: message => calls.push(["show-error", message]),
  };
  const output = { appendLine: message => calls.push(["log", message]) };
  const vscode = {
    workspace: {
      getConfiguration: () => ({ get: (key, fallback) => configuration[key] ?? fallback }),
    },
  };
  const controller = new ShutdownController({
    vscode,
    activityStore,
    humanActivity,
    shutdownSetup: { check: async () => ({ ready: true }) },
    shutdownCommand: { run: async () => { shutdownRuns += 1; } },
    codexSetup,
    presenter,
    output,
    now: () => 1_000,
  });
  return { activityStore, calls, codexSetup, configuration, controller, presenter, shutdownRuns: () => shutdownRuns };
}

test("controller startup preserves the fixed deadline and renders seconds", async t => {
  const { calls, controller } = fixture({ shutdownMode: "graceful" });
  t.after(() => controller.dispose());

  await controller.start();

  assert.deepEqual(calls.slice(0, 4), ["initialize", "human-start", "heartbeat", "activate-clients"]);
  assert(calls.some(call => Array.isArray(call) && call[0] === "inspect"));
  assert(calls.some(call => Array.isArray(call) && call[0] === "show-scheduled"));
});

test("immediate mode startup removes unused Codex relay overrides", async t => {
  const { calls, controller } = fixture();
  t.after(() => controller.dispose());

  await controller.start();

  assert(calls.includes("remove-relays"));
  assert.equal(calls.includes("activate-clients"), false);
});

test("controller aggregates relay, heartbeat, and invalid-command blockers", async t => {
  const { activityStore, calls, codexSetup, configuration, controller } = fixture();
  t.after(() => controller.dispose());
  codexSetup.isConfigured = () => false;
  configuration.shutdownCommand = ["shutdown", ""];
  activityStore.writeWindow = async () => { throw new Error("disk full"); };

  const safety = await controller.collectSafety("intent-1");

  assert(safety.blockers.some(message => message.includes("setup is required")));
  assert(safety.blockers.some(message => message.includes("cannot publish activity")));
  assert(safety.blockers.some(message => message.includes("non-empty string")));
  assert.equal(safety.codexGuardReady, false);
  assert.equal(safety.command, null);
  assert(calls.some(call => Array.isArray(call) && call[0] === "show-error" && call[1].includes("disk full")));
});

test("expired safety starts one grace sequence and later activity cancels it", async t => {
  const { calls, controller } = fixture({ shutdownMode: "graceful", deadline: 1_000 });
  t.after(() => controller.dispose());
  let starts = 0;
  let cancels = 0;
  let inProgress = false;
  Object.defineProperty(controller.shutdownSequence, "inProgress", { get: () => inProgress });
  controller.shutdownSequence.start = () => { starts += 1; inProgress = true; };
  controller.shutdownSequence.cancel = () => { cancels += 1; inProgress = false; };

  await controller.check();
  await controller.check();
  assert.equal(starts, 1);

  controller.noteActivity();
  await controller.checkPromise;
  assert(calls.some(call => Array.isArray(call) && call[0] === "inhibit"));
  assert(cancels >= 1);
});

test("graceful shutdown waits for blockers, then starts the existing grace period", async t => {
  const blockers = ["agent active"];
  const { controller } = fixture({ blockers, shutdownMode: "graceful", deadline: 1_000 });
  t.after(() => controller.dispose());
  const starts = [];
  controller.shutdownSequence.start = (duration, token) => starts.push([duration, token]);

  assert.equal((await controller.check()).policy.mode, "blocked");
  assert.deepEqual(starts, []);
  blockers.length = 0;
  assert.equal((await controller.check()).policy.mode, "expired");
  assert.deepEqual(starts, [[30_000, "stable"]]);
});

for (const inspectError of [null, new Error("coordinator unavailable")]) {
  test(`disabled shutdown never starts at an expired deadline${inspectError ? " when safety fails" : ""}`, async t => {
    const { controller, configuration, shutdownRuns } = fixture({ inspectError, shutdownMode: "graceful", deadline: 1_000 });
    configuration.enabled = false;
    t.after(() => controller.dispose());
    let starts = 0;
    controller.shutdownSequence.start = () => { starts += 1; };

    assert.equal((await controller.check()).policy.mode, "disabled");
    assert.equal(starts, 0);
    assert.equal(shutdownRuns(), 0);
  });
}

test("immediate mode shuts down at the fixed deadline without consulting activity guards", async t => {
  const { calls, controller } = fixture({ deadline: 1_000 });
  t.after(() => controller.dispose());
  let immediateStarts = 0;
  controller.shutdownSequence.startImmediate = () => { immediateStarts += 1; };

  const result = await controller.check();

  assert.equal(result.policy.mode, "expired");
  assert.equal(immediateStarts, 1);
  assert.equal(calls.some(call => Array.isArray(call) && call[0] === "inspect"), false);
});

test("countdown configuration is clamped between 60 and 120 minutes", () => {
  const { configuration, controller } = fixture();
  configuration.countdownMinutes = 20;
  assert.equal(controller.configuration().countdownDurationMs, 60 * 60_000);
  configuration.countdownMinutes = 90;
  assert.equal(controller.configuration().countdownDurationMs, 90 * 60_000);
  configuration.countdownMinutes = 300;
  assert.equal(controller.configuration().countdownDurationMs, 120 * 60_000);
  controller.dispose();
});

test("safety exceptions fail closed and concurrent checks share one evaluation", async t => {
  const { calls, controller, shutdownRuns } = fixture({ inspectError: new Error("coordinator unavailable"), shutdownMode: "graceful" });
  t.after(() => controller.dispose());

  const first = controller.check();
  const second = controller.check();
  const [result, concurrentResult] = await Promise.all([first, second]);

  assert.strictEqual(result, concurrentResult);
  assert.equal(calls.filter(call => Array.isArray(call) && call[0] === "inspect").length, 1);
  assert.equal(result.policy.mode, "blocked");
  assert.deepEqual(result.safety.blockers, ["Safety evaluation failed: coordinator unavailable"]);
  assert(calls.some(call => Array.isArray(call) && call[0] === "show-error"));
  assert.equal(shutdownRuns(), 0);
});

test("only an explicit reset writes a fresh deadline, and disposal clears active boundaries", async () => {
  const { calls, controller } = fixture();
  controller.shutdownSequence.cancel = reason => calls.push(["cancel", reason]);
  controller.configurationChanged();
  await controller.resetCountdown();
  controller.dispose();
  await new Promise(resolve => setImmediate(resolve));

  assert(calls.includes("human-activity"));
  assert(calls.some(call => Array.isArray(call) && call[0] === "reset-countdown" && call[1] === 3_600_000));
  assert(calls.includes("human-dispose"));
  assert(calls.includes("remove-window"));
  assert.equal(await controller.check(), controller.latest);
});

for (const [duration, expected] of [[undefined, 3_600_000], [1_800_000, 1_800_000], [900_000, 900_000]])
for (const deadline of [61_000, 7_201_000, 500, null]) {
  test(`extend adds ${expected}ms to the shared deadline ${deadline}`, async t => {
    const { controller } = fixture({ deadline });
    t.after(() => controller.dispose());
    controller.countdownDeadline = 999_999; // The saved value wins over a stale window.
    await controller.extendCountdown(duration);
    assert.equal(controller.countdownDeadline, Math.max(1_000, deadline ?? 1_000) + expected);
    await controller.extendCountdown(duration);
    assert.equal(controller.countdownDeadline, Math.max(1_000, deadline ?? 1_000) + expected * 2);
  });
}

for (const shutdownMode of ["immediate", "graceful"]) {
  test(`shutdown now sets 60 seconds and preserves ${shutdownMode} mode`, async t => {
    const { controller, configuration, calls, shutdownRuns } = fixture({ shutdownMode });
    t.after(() => controller.dispose());
    controller.shutdownSequence.cancel = reason => calls.push(["cancel", reason]);
    await controller.resetCountdown(60_000);
    assert.equal(controller.countdownRemainingMs(), 60_000);
    assert.equal(await controller.activityStore.readCountdownDeadline(), 61_000);
    assert.equal(configuration.shutdownMode, shutdownMode);
    assert.equal(shutdownRuns(), 0);
    assert(calls.some(call => Array.isArray(call) && call[0] === "cancel"));
    assert(calls.some(call => Array.isArray(call) && call[0] === "show-scheduled" && call[1] === 60_000));
  });
}

for (const shutdownMode of ["immediate", "graceful"]) {
  test(`missing permission blocks an enabled expired ${shutdownMode} timer`, async t => {
    const { controller, calls, shutdownRuns } = fixture({ shutdownMode, deadline: 1000 });
    t.after(() => controller.dispose());
    controller.shutdownSetup.check = async () => ({ ready: false, message: "sudo: a password is required" });
    controller.presenter.showSetupRequired = message => calls.push(["setup-required", message]);
    assert.equal((await controller.check()).policy.mode, "setup-required");
    assert.equal(shutdownRuns(), 0);
    assert(calls.some(call => Array.isArray(call) && call[0] === "setup-required"));
    assert.equal(controller.shutdownSequence.inProgress, false);
  });
}
