"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const test = require("node:test");
const {
  CleanupLock,
  LineProtocol,
  checkPlatformSupport,
  perUserLockPath,
  validateLeaseDirectory,
} = require("../src/cleanup-lock");
const { readProcessIdentity } = require("../src/process-inspector");

test("uses an atomic kernel lease that serializes hosts and releases cleanly", async context => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "codex-cleanup-flock-test-"));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const lockPath = path.join(directory, "cleanup.lock");

  const first = await new CleanupLock({ lockPath }).acquire();
  assert.equal(first.status, "acquired");
  assert.deepEqual(await new CleanupLock({ lockPath }).acquire(), { status: "busy" });
  assert.deepEqual(await first.release(), { status: "released" });

  const second = await new CleanupLock({ lockPath }).acquire();
  assert.equal(second.status, "acquired");
  assert.deepEqual(await second.release(), { status: "released" });
});

test("holds the cleanup lease while a pidfd signal is prepared, revalidated, and committed", async context => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "codex-cleanup-signal-test-"));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const lockPath = path.join(directory, "cleanup.lock");
  const lease = await new CleanupLock({ lockPath }).acquire();
  assert.equal(lease.status, "acquired");
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  context.after(() => {
    try { child.kill("SIGTERM"); } catch {}
  });
  const identity = readProcessIdentity(child.pid);

  await assert.rejects(
    lease.signal({ ...identity, startTimeTicks: "reused" }, async () => identity),
    error => error.code === "ESTALE",
  );
  assert.doesNotThrow(() => process.kill(child.pid, 0));

  const exited = once(child, "exit");
  const signaled = await lease.signal(identity, async () => {
    assert.deepEqual(await new CleanupLock({ lockPath }).acquire(), { status: "busy" });
    return identity;
  });
  assert.deepEqual(signaled, identity);
  const [, signal] = await exited;
  assert.equal(signal, "SIGTERM");
  assert.deepEqual(await lease.release(), { status: "released" });
});

test("buffers fragmented readiness and tears down malformed helpers", async context => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "codex-cleanup-protocol-test-"));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const fragmentedHelper = path.join(directory, "fragmented.js");
  fs.writeFileSync(fragmentedHelper, [
    "const readline = require('node:readline');",
    "process.stdout.write('RE');",
    "setTimeout(() => process.stdout.write('ADY\\n'), 10);",
    "readline.createInterface({ input: process.stdin }).on('line', line => {",
    "  if (JSON.parse(line).operation === 'release') {",
    "    process.stdout.write('{\\\"status\\\":\\\"released\\\"}\\n', () => process.exit(0));",
    "  }",
    "});",
  ].join("\n"));
  const fragmented = await new CleanupLock({
    lockPath: path.join(directory, "fragmented.lock"),
    pythonPath: process.execPath,
    helperPath: fragmentedHelper,
  }).acquire();
  assert.equal(fragmented.status, "acquired");
  assert.deepEqual(await fragmented.release(), { status: "released" });

  const malformedHelper = path.join(directory, "malformed.js");
  fs.writeFileSync(malformedHelper, "process.stdout.write('BROKEN\\n'); setInterval(() => {}, 1000);\n");
  let malformedChild;
  const malformed = await new CleanupLock({
    lockPath: path.join(directory, "malformed.lock"),
    pythonPath: process.execPath,
    helperPath: malformedHelper,
    spawnImpl(...args) {
      malformedChild = spawn(...args);
      return malformedChild;
    },
  }).acquire();
  assert.deepEqual(malformed, { status: "error", reason: "lease-helper-failed" });
  assert.notEqual(malformedChild.signalCode, null);
});

test("preflights the packaged Python and kernel pidfd prerequisite asynchronously", async () => {
  function probe(code) {
    const child = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => child.emit("exit", code, null));
    return child;
  }
  assert.equal(await checkPlatformSupport({ spawnImpl: () => probe(0) }), true);
  assert.equal(await checkPlatformSupport({ spawnImpl: () => probe(4) }), false);
  assert.equal(await checkPlatformSupport({ spawnImpl() { throw new Error("missing"); } }), false);
});

test("drains a final protocol line even when child exit is observed first", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stdin = new PassThrough();
  const protocol = new LineProtocol(child, 100);
  const line = protocol.nextLine();
  child.emit("exit", 0, null);
  child.stdout.end('{"status":"released"}\n');
  assert.equal(await line, '{"status":"released"}');
  protocol.close();
});

test("makes a protocol timeout terminal and ignores its late response", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stdin = new PassThrough();
  child.exitCode = null;
  child.signalCode = null;
  const writes = [];
  const signals = [];
  child.stdin.on("data", chunk => writes.push(chunk.toString()));
  child.kill = signal => {
    signals.push(signal);
    child.signalCode = signal;
  };
  const protocol = new LineProtocol(child, 10);

  await assert.rejects(
    protocol.request({ operation: "first" }),
    error => error.code === "ETIMEDOUT",
  );
  child.stdout.write('{"status":"late"}\n');
  await assert.rejects(
    protocol.request({ operation: "second" }),
    error => error.code === "ETIMEDOUT",
  );

  assert.deepEqual(signals, ["SIGTERM"]);
  assert.deepEqual(writes, ['{"operation":"first"}\n']);
  protocol.close();
});

test("uses one canonical per-user path and fails closed on runtime-root errors", () => {
  const fsImpl = {
    statSync(target) {
      assert.equal(target, "/run/user/1000");
      return { uid: 1000, isDirectory: () => true };
    },
  };
  assert.equal(
    perUserLockPath({ fsImpl, uid: 1000 }),
    "/run/user/1000/codex-host-cleanup/cleanup.lock",
  );

  const missing = new Error("missing");
  missing.code = "ENOENT";
  assert.equal(
    perUserLockPath({ fsImpl: { statSync() { throw missing; } }, uid: 1000 }),
    "/tmp/codex-host-cleanup-1000/cleanup.lock",
  );
  const denied = new Error("denied");
  denied.code = "EACCES";
  assert.throws(
    () => perUserLockPath({ fsImpl: { statSync() { throw denied; } }, uid: 1000 }),
    /denied/,
  );
});

test("rejects insecure or symlinked lease directories", context => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-cleanup-directory-test-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const realDirectory = path.join(root, "real");
  const symlinkDirectory = path.join(root, "link");
  fs.mkdirSync(realDirectory, { mode: 0o700 });
  fs.symlinkSync(realDirectory, symlinkDirectory);
  assert.throws(() => validateLeaseDirectory(symlinkDirectory), /not secure/);

  fs.chmodSync(realDirectory, 0o755);
  assert.throws(() => validateLeaseDirectory(realDirectory), /not secure/);
});

test("rejects a symlinked lease file without following it", async context => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "codex-cleanup-file-test-"));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const target = path.join(directory, "target");
  const lockPath = path.join(directory, "cleanup.lock");
  fs.writeFileSync(target, "unchanged", { mode: 0o600 });
  fs.symlinkSync(target, lockPath);

  assert.deepEqual(await new CleanupLock({ lockPath }).acquire(), {
    status: "error",
    reason: "lease-helper-failed",
  });
  assert.equal(fs.readFileSync(target, "utf8"), "unchanged");
});
