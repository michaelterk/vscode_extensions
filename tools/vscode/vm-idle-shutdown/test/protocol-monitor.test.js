"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createInhibitorPublisher, isAppServer } = require("../src/codex-proxy");
const { ProtocolMonitor } = require("../src/protocol-monitor");

function line(message) {
  return `${JSON.stringify(message)}\n`;
}

test("marks turn/start busy before the App Server responds", () => {
  let time = 100;
  const monitor = new ProtocolMonitor({ now: () => time });
  monitor.acceptClientChunk(line({ id: 7, method: "turn/start", params: { threadId: "thread-1" } }));
  assert.equal(monitor.snapshot().activeCount, 1);
  assert.equal(monitor.snapshot().lastAgentActivityAt, 100);
  assert.equal(monitor.snapshot().activitySequence, 1);
  assert.equal(monitor.snapshot().ready, true);

  time = 200;
  monitor.acceptServerChunk(line({ id: 7, result: { turn: { id: "turn-1" } } }));
  assert.equal(monitor.snapshot().activeCount, 1);
  monitor.acceptServerChunk(line({
    method: "turn/completed",
    params: { turn: { id: "turn-1", status: "completed" } },
  }));
  assert.equal(monitor.snapshot().activeCount, 0);
  assert.equal(monitor.snapshot().lastAgentActivityAt, 200);
});

test("accepts valid operational traffic as proof of initialization", () => {
  const monitor = new ProtocolMonitor();
  monitor.acceptServerChunk(line({
    method: "turn/started",
    params: { turn: { id: "turn-1" } },
  }));
  assert.equal(monitor.snapshot().ready, true);
  assert.equal(monitor.snapshot().protocolFault, null);
});

test("marks missing and duplicate turn request ids as protocol faults", () => {
  const missing = new ProtocolMonitor();
  missing.acceptClientChunk(line({ method: "turn/start", params: { threadId: "thread-1" } }));
  assert.match(missing.snapshot().protocolFault, /did not contain an id/);

  const duplicate = new ProtocolMonitor();
  duplicate.acceptClientChunk(line({ id: 7, method: "turn/start", params: { threadId: "thread-1" } }));
  duplicate.acceptClientChunk(line({ id: 7, method: "turn/start", params: { threadId: "thread-2" } }));
  assert.match(duplicate.snapshot().protocolFault, /reused an outstanding id/);
});

test("learns active runtime status from thread list responses", () => {
  const monitor = new ProtocolMonitor();
  monitor.acceptClientChunk(line({ id: 9, method: "thread/list", params: { limit: 25 } }));
  assert.equal(monitor.snapshot().uncertainCount, 1);
  monitor.acceptServerChunk(line({
    id: 9,
    result: {
      data: [
        { id: "thread-active", status: { type: "active", activeFlags: ["waitingOnApproval"] } },
        { id: "thread-idle", status: { type: "idle" } },
      ],
    },
  }));
  assert.equal(monitor.snapshot().activeCount, 1);
  assert.equal(monitor.snapshot().uncertainCount, 0);
});

test("fails closed when thread status discovery fails or is incomplete", () => {
  const failed = new ProtocolMonitor();
  failed.acceptClientChunk(line({ id: 10, method: "thread/read", params: { threadId: "thread-1" } }));
  failed.acceptServerChunk(line({ id: 10, error: { message: "unavailable" } }));
  assert.match(failed.snapshot().protocolFault, /could not be verified/);

  const paginated = new ProtocolMonitor();
  paginated.acceptClientChunk(line({ id: 11, method: "thread/list", params: { limit: 25 } }));
  paginated.acceptServerChunk(line({ id: 11, result: { data: [], nextCursor: "more" } }));
  assert.match(paginated.snapshot().protocolFault, /incomplete/);
});

test("keeps active and uncertain thread states fail-closed", () => {
  const monitor = new ProtocolMonitor();
  monitor.acceptServerChunk(line({
    method: "thread/status/changed",
    params: { threadId: "thread-1", status: { type: "active", activeFlags: ["waitingOnApproval"] } },
  }));
  assert.equal(monitor.snapshot().activeCount, 1);

  monitor.acceptServerChunk(line({
    method: "thread/status/changed",
    params: { threadId: "thread-1", status: { type: "systemError" } },
  }));
  assert.equal(monitor.snapshot().activeCount, 0);
  assert.equal(monitor.snapshot().uncertainCount, 1);

  monitor.acceptServerChunk(line({
    method: "thread/status/changed",
    params: { threadId: "thread-1", status: { type: "idle" } },
  }));
  assert.equal(monitor.snapshot().uncertainCount, 0);
});

test("protocol parse failures permanently block that relay", () => {
  const monitor = new ProtocolMonitor();
  monitor.acceptServerChunk("not-json\n");
  assert.match(monitor.snapshot().protocolFault, /could not be parsed/);
  monitor.acceptServerChunk(line({ method: "thread/closed", params: { threadId: "thread-1" } }));
  assert.match(monitor.snapshot().protocolFault, /could not be parsed/);
});

test("recognizes only the long-running app-server command", () => {
  assert.equal(isAppServer(["-c", "x=true", "app-server", "--analytics-default-enabled"]), true);
  assert.equal(isAppServer(["app-server", "generate-ts", "--out", "/tmp/schema"]), false);
  assert.equal(isAppServer(["exec", "do work"]), false);
});

test("an inhibitor write failure faults once without recursive retry", () => {
  let attempts = 0;
  let faults = 0;
  let publish;
  publish = createInhibitorPublisher({
    stateDirectory: "/state",
    currentIntent: () => "intent-1",
    publishInhibitor: () => {
      attempts += 1;
      throw new Error("disk full");
    },
    onFault: () => {
      faults += 1;
      publish();
    },
  });
  publish();
  assert.equal(attempts, 1);
  assert.equal(faults, 1);
});
