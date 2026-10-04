"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { ActivityStore, atomicWriteJson } = require("../src/activity-store");

function windowRecord(overrides = {}) {
  return {
    version: 2,
    pid: 101,
    heartbeatAt: 19_000,
    activitySupported: true,
    active: false,
    activitySequence: 1,
    shutdownIntentId: null,
    lastHumanActivityAt: 15_000,
    terminalExecutionCount: 0,
    terminalProcessIds: [],
    terminalProcessPendingCount: 0,
    terminalProcessErrorCount: 0,
    taskExecutionCount: 0,
    debugSessionCount: 0,
    ...overrides,
  };
}

function proxyRecord(overrides = {}) {
  return {
    version: 2,
    instanceId: "proxy-instance",
    proxyPid: 201,
    codexPid: 202,
    heartbeatAt: 19_000,
    running: true,
    ready: true,
    protocolFault: null,
    activeCount: 0,
    uncertainCount: 0,
    activitySequence: 2,
    shutdownIntentId: null,
    lastAgentActivityAt: 18_000,
    ...overrides,
  };
}

async function fixture(t, {
  time = 20_000,
  alive = new Set([101, 201, 202]),
  processInspector = {
    inspect: async () => ({ busyTerminalPids: [], unknownCodexPids: [], error: null }),
  },
} = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "vm-idle-store-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = new ActivityStore({
    directory,
    now: () => time,
    processAlive: (pid) => alive.has(pid),
    processInspector,
  });
  await store.initialize();
  return { directory, store };
}

test("accepts fresh inactive windows and a healthy idle relay", async (t) => {
  const { directory, store } = await fixture(t);
  await atomicWriteJson(path.join(directory, "window-101-a.json"), windowRecord());
  await atomicWriteJson(path.join(directory, "proxy-201.json"), proxyRecord());
  const result = await store.inspect();
  assert.deepEqual(result.blockers, []);
  assert.equal(result.healthyProxyCount, 1);
  assert.equal(result.latestActivityAt, 18_000);
  assert.match(result.activityToken, /window-101-a\.json:1/);
});

test("blocks active users, terminal work, and active Codex turns", async (t) => {
  const { directory, store } = await fixture(t);
  await atomicWriteJson(path.join(directory, "window-101-a.json"), windowRecord({
    heartbeatAt: 20_000,
    active: true,
    lastHumanActivityAt: 20_000,
    terminalExecutionCount: 1,
  }));
  await atomicWriteJson(path.join(directory, "proxy-201.json"), proxyRecord({
    heartbeatAt: 20_000,
    activeCount: 1,
    lastAgentActivityAt: 20_000,
  }));
  const result = await store.inspect();
  assert(result.blockers.some((value) => value.includes("recent user input")));
  assert(result.blockers.some((value) => value.includes("terminal command")));
  assert(result.blockers.some((value) => value.includes("Codex turn")));
});

test("blocks stale heartbeats from live monitors", async (t) => {
  const { directory, store } = await fixture(t);
  await atomicWriteJson(path.join(directory, "window-101-a.json"), windowRecord({
    heartbeatAt: 1,
    lastHumanActivityAt: 1,
  }));
  const result = await store.inspect({ requireHealthyProxy: false });
  assert(result.blockers.some((value) => value.includes("stale heartbeat")));
});

test("blocks malformed and future-dated live activity records", async (t) => {
  const { directory, store } = await fixture(t);
  await atomicWriteJson(path.join(directory, "window-101-a.json"), windowRecord({
    terminalExecutionCount: -1,
  }));
  await atomicWriteJson(path.join(directory, "proxy-201.json"), proxyRecord({
    heartbeatAt: 30_000,
  }));
  const result = await store.inspect();
  assert(result.blockers.some((value) => value.includes("invalid (invalid terminalExecutionCount)")));
  assert(result.blockers.some((value) => value.includes("invalid (invalid heartbeat timestamp)")));
});

test("requires shutdown-intent acknowledgement and honors synchronous inhibitors", async (t) => {
  const { directory, store } = await fixture(t);
  await atomicWriteJson(path.join(directory, "window-101-a.json"), windowRecord());
  await atomicWriteJson(path.join(directory, "proxy-201.json"), proxyRecord());
  const intentId = await store.beginShutdownIntent();
  let result = await store.inspect();
  assert(result.blockers.some((value) => value.includes("has not acknowledged shutdown intent")));

  await atomicWriteJson(path.join(directory, "window-101-a.json"), windowRecord({ shutdownIntentId: intentId }));
  await atomicWriteJson(path.join(directory, "proxy-201.json"), proxyRecord({ shutdownIntentId: intentId }));
  result = await store.inspect();
  assert.deepEqual(result.blockers, []);

  assert.equal(store.publishShutdownInhibitor("test input"), true);
  result = await store.inspect();
  assert(result.blockers.some((value) => value.includes("after shutdown confirmation began")));
  await store.clearShutdownIntent(intentId);
});

test("blocks malformed shutdown-intent state", async (t) => {
  const { directory, store } = await fixture(t);
  await fs.writeFile(path.join(directory, "shutdown-intent.json"), "not-json\n");
  const result = await store.inspect({ requiredHealthyProxyCount: 0 });
  assert(result.blockers.some((value) => value.includes("malformed or unreadable")));
});

test("requires the exact owned intent throughout final inspection", async (t) => {
  const { directory, store } = await fixture(t);
  const intentId = await store.beginShutdownIntent();
  await fs.unlink(path.join(directory, "shutdown-intent.json"));
  const result = await store.inspect({ expectedIntentId: intentId, requiredHealthyProxyCount: 0 });
  assert(result.blockers.some((value) => value.includes("changed or disappeared")));
});

test("detects an inhibitor published after the initial directory enumeration", async (t) => {
  let store;
  const processInspector = {
    inspect: async () => {
      store.publishShutdownInhibitor("interleaved input");
      return { busyTerminalPids: [], unknownCodexPids: [], error: null };
    },
  };
  const created = await fixture(t, { processInspector });
  store = created.store;
  const intentId = await store.beginShutdownIntent();
  const result = await store.inspect({ expectedIntentId: intentId, requiredHealthyProxyCount: 0 });
  assert(result.blockers.some((value) => value.includes("after shutdown confirmation began")));
  await store.clearShutdownIntent(intentId);
});

test("shares one fixed countdown across windows and resets it explicitly", async (t) => {
  const { store } = await fixture(t);
  const initial = await store.ensureCountdownDeadline(60 * 60_000);
  assert.equal(initial, 20_000 + 60 * 60_000);
  assert.equal(await store.ensureCountdownDeadline(120 * 60_000), initial);
  assert.equal(await store.readCountdownDeadline(), initial);

  const reset = await store.resetCountdownDeadline(90 * 60_000);
  assert.equal(reset, 20_000 + 90 * 60_000);
  assert.equal(await store.readCountdownDeadline(), reset);
});

test("fails closed when shared countdown state is malformed", async (t) => {
  const { directory, store } = await fixture(t);
  await fs.writeFile(path.join(directory, "countdown.json"), "not-json\n");
  await assert.rejects(
    store.readCountdownDeadline(),
    /countdown state is unreadable/,
  );
});

test("shutdown lock has one live owner", async (t) => {
  const { store } = await fixture(t, { alive: new Set([process.pid]) });
  assert.equal(await store.tryAcquireShutdownLock(), true);
  assert.equal(await store.tryAcquireShutdownLock(), false);
  await store.releaseShutdownLock();
  assert.equal(await store.tryAcquireShutdownLock(), true);
});
