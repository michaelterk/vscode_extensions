"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  CodexHostCleaner,
  hostItem,
  plural,
  summarizeFailures,
  waitForRelease,
} = require("../src/host-cleaner");

function host(pid, startTimeTicks = String(pid * 100), lockCount = 1) {
  return {
    pid,
    startTimeTicks,
    processCwd: `/workspace/${pid}`,
    lockCount,
    appServers: [{
      pid: pid + 1,
      startTimeTicks: String((pid + 1) * 100),
      locks: [{ key: `00:00:${pid}`, target: `/x/thread-writer-locks/${pid}.lock` }],
    }],
  };
}

function fixture({
  scans = [[]],
  pickedPids,
  confirmation,
  waitResult = true,
  signalError,
  lockStatus = "acquired",
  leaseHeld = true,
  releaseStatus = "released",
  showStatus = () => {},
} = {}) {
  const events = [];
  let scan = 0;
  const vscode = {
    window: {
      showInformationMessage: async message => {
        events.push(["info", message]);
        return showStatus();
      },
      showWarningMessage: async (message, ...args) => {
        events.push(["warning", message, ...args]);
        return args[0]?.modal ? confirmation : showStatus();
      },
      showQuickPick: async (items, options) => {
        events.push(["pick", items, options]);
        if (pickedPids === undefined) return undefined;
        return items.filter(item => pickedPids.includes(item.host.pid));
      },
    },
  };
  const inspector = {
    async findCandidateHosts() { return scans[Math.min(scan++, scans.length - 1)]; },
  };
  const output = { appendLine: message => events.push(["output", message]) };
  const cleanupLock = {
    async acquire() {
      events.push(["acquire"]);
      if (lockStatus === "busy") return { status: "busy" };
      if (lockStatus === "error") return { status: "error", reason: "lease-unreadable" };
      return {
        status: "acquired",
        async signal(candidate, revalidate) {
          events.push(["prepare", candidate.pid]);
          if (!leaseHeld) {
            const error = new Error("lease lost");
            error.code = "ELEASE";
            throw error;
          }
          const current = await revalidate();
          if (!current) {
            const error = new Error("target changed");
            error.code = "ESTALE";
            throw error;
          }
          events.push(["signal", candidate.pid]);
          if (signalError) {
            const error = new Error("private diagnostic");
            error.code = signalError;
            throw error;
          }
          return current;
        },
        async release() {
          events.push(["release"]);
          return releaseStatus === "released"
            ? { status: "released" }
            : { status: "error", reason: "lease-release-failed" };
        },
      };
    },
  };
  const cleaner = new CodexHostCleaner({
    vscode,
    output,
    cleanupLock,
    inspector,
    wait: async candidate => {
      events.push(["wait", candidate.pid]);
      return waitResult;
    },
  });
  return { cleaner, events };
}

test("reports a clean host and always releases the cleanup lease", async () => {
  const { cleaner, events } = fixture();
  assert.deepEqual(await cleaner.clearStaleHosts(), { status: "clean" });
  assert.match(events.find(([kind]) => kind === "info")[1], /No other Codex hosts/);
  assert.equal(plural(1, "host"), "1 host");
  assert.equal(plural(2, "host"), "2 hosts");
});

for (const status of ["clean", "cleared", "incomplete"]) {
  test(`releases the lease while the ${status} notification remains open`, async () => {
    const shown = Promise.withResolvers();
    const dismissed = Promise.withResolvers();
    const { cleaner, events } = fixture({
      scans: status === "clean" ? [[]] : [[host(20)]],
      pickedPids: [20],
      confirmation: "Stop 1 Host",
      waitResult: status === "cleared",
      showStatus() {
        shown.resolve();
        return dismissed.promise;
      },
    });
    const command = cleaner.clearStaleHosts();
    await shown.promise;
    try {
      const expected = status === "clean" ? ["acquire", "release", "info"] : [
        "acquire", "pick", "warning", "prepare", "signal", "wait", "output", "release",
        status === "cleared" ? "info" : "warning",
      ];
      assert.deepEqual(events.map(([kind]) => kind), expected);
    } finally {
      dismissed.resolve();
    }
    assert.equal((await command).status, status);
  });
}

test("reports a held per-user cleanup lease", async () => {
  const { cleaner, events } = fixture({ lockStatus: "busy" });
  assert.deepEqual(await cleaner.clearStaleHosts(), { status: "busy" });
  assert(events.some(([kind, message]) => kind === "info" && /lease is already held for this user on this host/.test(message)));
  assert.equal(events.some(([kind]) => kind === "pick"), false);
});

test("reports a sanitized safety-lease read failure instead of concurrency", async () => {
  const { cleaner, events } = fixture({ lockStatus: "error" });
  assert.deepEqual(await cleaner.clearStaleHosts(), { status: "error", reason: "lease-unreadable" });
  assert(events.some(([kind, message]) => kind === "output" && /lease-unreadable:1/.test(message)));
});

test("reports a sanitized retryable safety-lease release failure", async () => {
  const { cleaner, events } = fixture({ releaseStatus: "error" });
  assert.deepEqual(await cleaner.clearStaleHosts(), { status: "clean" });
  assert(events.some(([kind, message]) => kind === "output" && /lease-release-failed:1/.test(message)));
  assert(events.some(([kind, message]) => kind === "warning" && /could not be released/.test(message)));
});

test("requires the user to select identifiable hosts before confirmation", async () => {
  const hosts = [host(20, "a", 2), host(30, "b", 1)];
  const cancelled = fixture({ scans: [hosts] });
  assert.deepEqual(await cancelled.cleaner.clearStaleHosts(), { status: "cancelled" });
  assert.equal(cancelled.events.some(([kind]) => kind === "warning"), false);

  const picked = fixture({ scans: [hosts], pickedPids: [30] });
  assert.deepEqual(await picked.cleaner.clearStaleHosts(), { status: "cancelled" });
  const pickEvent = picked.events.find(([kind]) => kind === "pick");
  assert.deepEqual(pickEvent[1].map(item => item.label), [
    "$(window) VS Code host 20",
    "$(window) VS Code host 30",
  ]);
  assert.equal(pickEvent[2].canPickMany, true);
  const warning = picked.events.find(([kind]) => kind === "warning");
  assert.match(warning[1], /1 selected VS Code host/);
  assert.match(warning[2].detail, /Host PIDs: 30/);
});

test("binds confirmation to exact host, app-server, and lock identities", async () => {
  const original = host(20, "a", 2);
  const reused = host(20, "reused", 2);
  const changed = fixture({
    scans: [[original], [reused]],
    pickedPids: [20],
    confirmation: "Stop 1 Host",
  });
  assert.deepEqual(await changed.cleaner.clearStaleHosts(), {
    status: "incomplete",
    selected: 1,
    stopped: 0,
    releasedLocks: 0,
    failures: 1,
  });
  assert.equal(changed.events.some(([kind]) => kind === "signal"), false);

  const changedLock = structuredClone(original);
  changedLock.appServers[0].locks[0].key = "00:00:replacement";
  const lockReplaced = fixture({
    scans: [[original], [changedLock]],
    pickedPids: [20],
    confirmation: "Stop 1 Host",
  });
  await lockReplaced.cleaner.clearStaleHosts();
  assert.equal(lockReplaced.events.some(([kind]) => kind === "signal"), false);
});

test("reports only locks whose host and app-server exit were verified", async () => {
  const hosts = [host(20, "a", 2), host(30, "b", 1)];
  const cleared = fixture({
    scans: [hosts, hosts],
    pickedPids: [20, 30],
    confirmation: "Stop 2 Hosts",
  });
  assert.deepEqual(await cleared.cleaner.clearStaleHosts(), {
    status: "cleared",
    stopped: 2,
    releasedLocks: 3,
  });
  assert.deepEqual(
    cleared.events.filter(([kind]) => kind === "signal").map(([, pid]) => pid),
    [20, 30],
  );
  assert.equal(cleared.events.filter(([kind]) => kind === "wait").length, 2);
  assert(cleared.events.some(([kind, message]) => kind === "output" && /stopped=2 locks=3 failures=0/.test(message)));

  const remaining = fixture({
    scans: [[hosts[0]], [hosts[0]]],
    pickedPids: [20],
    confirmation: "Stop 1 Host",
    waitResult: false,
  });
  assert.deepEqual(await remaining.cleaner.clearStaleHosts(), {
    status: "incomplete",
    selected: 1,
    stopped: 0,
    releasedLocks: 0,
    failures: 1,
  });
  assert(remaining.events.some(([kind, message]) => (
    kind === "output" && /reasons=host-or-lock-remains:1/.test(message)
  )));
});

test("logs sanitized failure categories without raw exception messages", async () => {
  const candidate = host(20, "a", 2);
  const failed = fixture({
    scans: [[candidate], [candidate]],
    pickedPids: [20],
    confirmation: "Stop 1 Host",
    signalError: "EPERM",
  });
  assert.deepEqual(await failed.cleaner.clearStaleHosts(), {
    status: "incomplete",
    selected: 1,
    stopped: 0,
    releasedLocks: 0,
    failures: 1,
  });
  const output = failed.events.find(([kind]) => kind === "output")[1];
  assert.match(output, /reasons=permission-denied:1/);
  assert.doesNotMatch(output, /private diagnostic/);
  assert.equal(summarizeFailures([
    { reason: "timeout" },
    { reason: "denied" },
    { reason: "timeout" },
  ]), "denied:1,timeout:2");
});

test("fails closed if the safety lease is lost before signaling", async () => {
  const candidate = host(20, "a", 2);
  const failed = fixture({
    scans: [[candidate], [candidate]],
    pickedPids: [20],
    confirmation: "Stop 1 Host",
    leaseHeld: false,
  });
  assert.deepEqual(await failed.cleaner.clearStaleHosts(), {
    status: "incomplete",
    selected: 1,
    stopped: 0,
    releasedLocks: 0,
    failures: 1,
  });
  assert.equal(failed.events.some(([kind]) => kind === "signal"), false);
  assert(failed.events.some(([kind, message]) => (
    kind === "output" && /reasons=safety-lease-lost:1/.test(message)
  )));
});

test("waits for both host exit and writer-lock release within a bounded timeout", async () => {
  let time = 0;
  let checks = 0;
  const candidate = host(20);
  const released = await waitForRelease(candidate, () => ++checks >= 3, {
    timeoutMs: 10,
    pollIntervalMs: 1,
    now: () => time,
    delay: async milliseconds => { time += milliseconds; },
  });
  assert.equal(released, true);
  assert(checks >= 3);

  time = 0;
  const timedOut = await waitForRelease(candidate, () => false, {
    timeoutMs: 2,
    pollIntervalMs: 1,
    now: () => time,
    delay: async milliseconds => { time += milliseconds; },
  });
  assert.equal(timedOut, false);
  assert.match(hostItem(candidate).detail, /\/workspace\/20 · Codex app-server 1 process 21/);
});
