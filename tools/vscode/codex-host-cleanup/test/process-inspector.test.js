"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const test = require("node:test");
const {
  ProcessInspector,
  discoverCandidateHosts,
  inspectHostRelease,
  isCodexAppServer,
  isExtensionHost,
  isThreadWriterLock,
  parseCommandLine,
  parseHeldWriteLock,
  parseProcessStat,
  readActiveLockKeys,
  readHeldLocks,
  readProcessIdentity,
  sameCandidate,
  sameProcess,
  snapshotProcesses,
  snapshotProcessesInWorker,
  sortedLockKeys,
} = require("../src/process-inspector");

function locks(pid, targets) {
  return targets.map((target, index) => ({ target, key: `00:00:${pid}${index}` }));
}

function record(pid, parentPid, args, lockTargets = [], startTimeTicks = String(pid * 100)) {
  return {
    pid,
    parentPid,
    args,
    locks: locks(pid, lockTargets),
    startTimeTicks,
    processCwd: `/workspace/${pid}`,
  };
}

function statLine(pid, command, parentPid, startTimeTicks) {
  const fields = Array(20).fill("0");
  fields[0] = "S";
  fields[1] = String(parentPid);
  fields[19] = String(startTimeTicks);
  return `${pid} (${command}) ${fields.join(" ")}`;
}

test("recognizes process metadata and advisory writer-lock inode keys", () => {
  assert.deepEqual(parseCommandLine(Buffer.from("/bin/codex\0app-server\0")), ["/bin/codex", "app-server"]);
  assert.deepEqual(parseProcessStat(statLine(42, "extension host", 7, 987)), {
    parentPid: 7,
    startTimeTicks: "987",
  });
  assert.throws(() => parseProcessStat("broken"), /Malformed/);
  assert.throws(() => parseProcessStat("1 (x) S"), /Incomplete/);
  assert.equal(isExtensionHost(["node", "--type=extensionHost"]), true);
  assert.equal(isExtensionHost(["node", "--type", "extensionHost"]), true);
  assert.equal(isExtensionHost(["node", "--type=fileWatcher"]), false);
  assert.equal(isCodexAppServer(["/opt/codex", "app-server", "--flag"]), true);
  assert.equal(isCodexAppServer(["/opt/codex-helper", "app-server"]), false);
  assert.equal(isThreadWriterLock("/home/me/.codex/thread-writer-locks/thread.lock"), true);
  assert.equal(isThreadWriterLock("/home/me/.codex/state.lock"), false);
  assert.deepEqual(
    parseHeldWriteLock("lock:\t1: FLOCK ADVISORY WRITE 42 00:45:987 0 EOF\n"),
    { key: "00:45:987" },
  );
  assert.equal(parseHeldWriteLock("pos:\t0\nflags:\t0100000\n"), null);
  assert.equal(sameProcess({ pid: 1, startTimeTicks: "a" }, { pid: 1, startTimeTicks: "a" }), true);
});

test("finds other extension hosts and binds candidates to exact app-server locks", () => {
  const records = [
    record(10, 1, ["node", "--type=extensionHost"]),
    record(11, 10, ["/opt/codex", "app-server"], ["/x/thread-writer-locks/current.lock"]),
    record(20, 1, ["node", "--type=extensionHost"], [], "old-start"),
    record(21, 20, ["node", "proxy"]),
    record(22, 21, ["/opt/codex", "app-server"], ["/x/thread-writer-locks/one.lock"]),
    record(23, 20, ["/opt/codex", "app-server"], ["/x/thread-writer-locks/two.lock"]),
    record(30, 1, ["node", "--type=extensionHost"]),
    record(31, 30, ["/opt/codex", "app-server"]),
  ];
  const candidates = discoverCandidateHosts(records, 10);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].pid, 20);
  assert.equal(candidates[0].processCwd, "/workspace/20");
  assert.deepEqual(candidates[0].appServers.map(server => server.pid), [22, 23]);
  assert.equal(candidates[0].lockCount, 2);
  assert.deepEqual(sortedLockKeys(candidates[0]), ["00:00:220", "00:00:230"]);
  assert.equal(sameCandidate(candidates[0], structuredClone(candidates[0])), true);
  const replaced = structuredClone(candidates[0]);
  replaced.appServers[0].startTimeTicks = "replaced";
  assert.equal(sameCandidate(candidates[0], replaced), false);
});

test("snapshots consistent process generations and scans descriptors only for Codex", async () => {
  const procRoot = "/fake-proc";
  const files = new Map([
    [path.join(procRoot, "10", "cmdline"), Buffer.from("node\0--type=extensionHost\0")],
    [path.join(procRoot, "10", "stat"), statLine(10, "node", 1, 1000)],
    [path.join(procRoot, "11", "cmdline"), Buffer.from("/opt/codex\0app-server\0")],
    [path.join(procRoot, "11", "stat"), statLine(11, "codex", 10, 1100)],
    [path.join(procRoot, "11", "fdinfo", "4"), "lock:\t1: FLOCK ADVISORY WRITE 11 00:45:987 0 EOF\n"],
  ]);
  const fsImpl = {
    readdirSync(target, options) {
      if (target === procRoot) {
        assert.deepEqual(options, { withFileTypes: true });
        return [
          { name: "self", isDirectory: () => false },
          { name: "10", isDirectory: () => true },
          { name: "11", isDirectory: () => true },
          { name: "12", isDirectory: () => true },
        ];
      }
      assert.equal(target, path.join(procRoot, "11", "fd"));
      return ["4", "5"];
    },
    statSync(target) { return { uid: target.endsWith("/12") ? 999 : 1000 }; },
    readFileSync(target) {
      if (!files.has(target)) throw new Error("missing");
      return files.get(target);
    },
    readlinkSync(target) {
      if (target.endsWith("/10/cwd")) return "/workspace/current";
      if (target.endsWith("/4")) return "/home/me/.codex/thread-writer-locks/thread.lock";
      throw new Error("closed");
    },
  };
  const records = snapshotProcesses({ fsImpl, procRoot, uid: 1000 });
  assert.equal(records.length, 2);
  assert.deepEqual(records[1].locks, [{
    key: "00:45:987",
    target: "/home/me/.codex/thread-writer-locks/thread.lock",
  }]);

  const inspector = new ProcessInspector({
    currentPid: 10,
    takeSnapshot: async () => records,
    inspectRelease: async () => true,
  });
  assert.deepEqual(await inspector.findCandidateHosts(), []);
  assert.equal(await inspector.isHostReleased({}), true);
});

test("verifies release by lock inode even after the original owner disappears", () => {
  const procRoot = "/fake-proc";
  const host = {
    pid: 20,
    startTimeTicks: "gone",
    appServers: [{ pid: 21, startTimeTicks: "gone", locks: [{ key: "00:45:987" }] }],
  };
  const files = new Map([
    [path.join(procRoot, "locks"), "1: FLOCK ADVISORY WRITE 999 00:45:987 0 EOF\n"],
  ]);
  const fsImpl = { readFileSync: target => {
    if (!files.has(target)) {
      const error = new Error("missing");
      error.code = "ENOENT";
      throw error;
    }
    return files.get(target);
  } };
  assert.deepEqual([...readActiveLockKeys({ fsImpl, procRoot })], ["00:45:987"]);
  assert.equal(inspectHostRelease(host, { fsImpl, procRoot }), false);
  files.set(path.join(procRoot, "locks"), "");
  assert.equal(inspectHostRelease(host, { fsImpl, procRoot }), true);

  const denied = new Error("denied");
  denied.code = "EACCES";
  assert.equal(inspectHostRelease(host, {
    procRoot,
    fsImpl: { readFileSync(target) {
      if (target === path.join(procRoot, "locks")) return "";
      throw denied;
    } },
  }), false);
});

test("takes the production process snapshot outside the extension-host event loop", async () => {
  const records = await snapshotProcessesInWorker();
  assert(Array.isArray(records));
  assert(records.every(record => Number.isInteger(record.pid) && Array.isArray(record.args)));
});

test("reads an actual Linux lock and observes it after descriptor inheritance", {
  skip: process.platform !== "linux" || spawnSync("flock", ["--version"]).error ? "requires Linux flock" : false,
}, async context => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "codex-host-cleanup-lock-test-"));
  const lockDirectory = path.join(directory, "thread-writer-locks");
  const lockPath = path.join(lockDirectory, "inherited.lock");
  fs.mkdirSync(lockDirectory);
  const script = [
    "exec 9>\"$1\"",
    "flock -x 9",
    "exec -a codex \"$2\" -e 'setInterval(() => {}, 1000)' app-server",
  ].join("; ");
  const child = spawn("bash", ["-c", script, "cleanup-test", lockPath, process.execPath], { stdio: "ignore" });
  context.after(() => {
    try { child.kill("SIGTERM"); } catch {}
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const deadline = Date.now() + 2_000;
  let held = [];
  while (Date.now() < deadline) {
    try {
      held = readHeldLocks(path.join("/proc", String(child.pid)));
      if (held.some(lock => lock.target === lockPath)) break;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.equal(isCodexAppServer(parseCommandLine(fs.readFileSync(`/proc/${child.pid}/cmdline`))), true);
  assert(held.some(lock => lock.target === lockPath));
  assert(readActiveLockKeys().has(held[0].key));
  assert.deepEqual(readProcessIdentity(child.pid), {
    pid: child.pid,
    startTimeTicks: readProcessIdentity(child.pid).startTimeTicks,
  });
});
