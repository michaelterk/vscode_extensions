"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { Worker, isMainThread, parentPort, workerData } = require("node:worker_threads");

const MAX_ANCESTOR_DEPTH = 32;

function parseCommandLine(value) {
  return Buffer.isBuffer(value)
    ? value.toString("utf8").split("\0").filter(Boolean)
    : String(value).split("\0").filter(Boolean);
}

function parseProcessStat(value) {
  const text = String(value);
  const commandEnd = text.lastIndexOf(")");
  if (commandEnd < 0) throw new Error("Malformed process stat");
  const fields = text.slice(commandEnd + 1).trim().split(/\s+/);
  if (fields.length < 20) throw new Error("Incomplete process stat");
  const parentPid = Number(fields[1]);
  const startTimeTicks = fields[19];
  if (!Number.isInteger(parentPid) || !startTimeTicks) throw new Error("Invalid process stat");
  return { parentPid, startTimeTicks };
}

function isExtensionHost(args) {
  return args.some((arg, index) => (
    arg === "--type=extensionHost"
    || (arg === "--type" && args[index + 1] === "extensionHost")
  ));
}

function isCodexAppServer(args) {
  return path.basename(args[0] || "") === "codex" && args.includes("app-server");
}

function isThreadWriterLock(target) {
  return /\/thread-writer-locks\/[^/]+\.lock(?: \(deleted\))?$/.test(target);
}

function parseHeldWriteLock(value) {
  for (const line of String(value).split("\n")) {
    const match = line.match(/^lock:\s+\d+:\s+\S+\s+\S+\s+WRITE\s+\S+\s+(\S+)\s+/);
    if (match) return { key: match[1] };
  }
  return null;
}

function readHeldLocks(processDirectory, { fsImpl = fs } = {}) {
  const locks = new Map();
  for (const descriptor of fsImpl.readdirSync(path.join(processDirectory, "fd"))) {
    try {
      const target = fsImpl.readlinkSync(path.join(processDirectory, "fd", descriptor));
      if (!isThreadWriterLock(target)) continue;
      const descriptorInfo = fsImpl.readFileSync(
        path.join(processDirectory, "fdinfo", descriptor),
        "utf8",
      );
      const held = parseHeldWriteLock(descriptorInfo);
      if (held) locks.set(held.key, { key: held.key, target });
    } catch {
      // File descriptors can disappear while the process is being sampled.
    }
  }
  return [...locks.values()];
}

function readActiveLockKeys({ fsImpl = fs, procRoot = "/proc" } = {}) {
  const keys = new Set();
  const value = fsImpl.readFileSync(path.join(procRoot, "locks"), "utf8");
  for (const line of String(value).split("\n")) {
    const match = line.match(/\b(?:READ|WRITE)\s+\S+\s+(\S+)\s+/);
    if (match) keys.add(match[1]);
  }
  return keys;
}

function readProcessIdentity(pid, { fsImpl = fs, procRoot = "/proc" } = {}) {
  const stat = parseProcessStat(fsImpl.readFileSync(path.join(procRoot, String(pid), "stat"), "utf8"));
  return { pid, startTimeTicks: stat.startTimeTicks };
}

function sameProcess(left, right) {
  return Boolean(left && right)
    && left.pid === right.pid
    && left.startTimeTicks === right.startTimeTicks;
}

function sortedLockKeys(host) {
  return [...new Set(host.appServers.flatMap(appServer => appServer.locks.map(lock => lock.key)))].sort();
}

function sameCandidate(left, right) {
  if (!sameProcess(left, right) || left.appServers.length !== right.appServers.length) return false;
  const rightServers = new Map(right.appServers.map(server => [server.pid, server]));
  return left.appServers.every(server => {
    const other = rightServers.get(server.pid);
    return sameProcess(server, other)
      && JSON.stringify(server.locks.map(lock => lock.key).sort())
        === JSON.stringify(other.locks.map(lock => lock.key).sort());
  });
}

function discoverCandidateHosts(records, currentPid) {
  const byPid = new Map(records.map(record => [record.pid, record]));
  const hosts = new Map();

  for (const record of records) {
    if (!isCodexAppServer(record.args) || !record.locks.length) continue;
    let ancestor = byPid.get(record.parentPid);
    const visited = new Set([record.pid]);
    for (let depth = 0; ancestor && depth < MAX_ANCESTOR_DEPTH; depth += 1) {
      if (visited.has(ancestor.pid)) break;
      visited.add(ancestor.pid);
      if (isExtensionHost(ancestor.args)) {
        if (ancestor.pid !== currentPid) {
          const host = hosts.get(ancestor.pid) || {
            pid: ancestor.pid,
            startTimeTicks: ancestor.startTimeTicks,
            processCwd: ancestor.processCwd,
            appServers: new Map(),
            lockKeys: new Set(),
          };
          host.appServers.set(record.pid, {
            pid: record.pid,
            startTimeTicks: record.startTimeTicks,
            locks: record.locks.map(lock => ({ ...lock })),
          });
          for (const lock of record.locks) host.lockKeys.add(lock.key);
          hosts.set(ancestor.pid, host);
        }
        break;
      }
      ancestor = byPid.get(ancestor.parentPid);
    }
  }

  return [...hosts.values()]
    .map(host => ({
      pid: host.pid,
      startTimeTicks: host.startTimeTicks,
      processCwd: host.processCwd,
      appServers: [...host.appServers.values()].sort((left, right) => left.pid - right.pid),
      lockCount: host.lockKeys.size,
    }))
    .sort((left, right) => left.pid - right.pid);
}

function snapshotProcesses({
  fsImpl = fs,
  procRoot = "/proc",
  uid = typeof process.getuid === "function" ? process.getuid() : null,
} = {}) {
  const records = [];
  let entries;
  try {
    entries = fsImpl.readdirSync(procRoot, { withFileTypes: true });
  } catch (error) {
    throw new Error(`Cannot inspect Linux processes: ${error.message}`);
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || !/^\d+$/.test(entry.name)) continue;
    const processDirectory = path.join(procRoot, entry.name);
    try {
      if (uid !== null && fsImpl.statSync(processDirectory).uid !== uid) continue;
      const pid = Number(entry.name);
      const statBefore = parseProcessStat(fsImpl.readFileSync(path.join(processDirectory, "stat"), "utf8"));
      const args = parseCommandLine(fsImpl.readFileSync(path.join(processDirectory, "cmdline")));
      if (!args.length) continue;
      let processCwd;
      if (isExtensionHost(args)) {
        try {
          processCwd = fsImpl.readlinkSync(path.join(processDirectory, "cwd"));
        } catch {
          // The process cwd is only a user-facing hint.
        }
      }
      const locks = isCodexAppServer(args) ? readHeldLocks(processDirectory, { fsImpl }) : [];
      const statAfter = parseProcessStat(fsImpl.readFileSync(path.join(processDirectory, "stat"), "utf8"));
      if (statBefore.parentPid !== statAfter.parentPid
        || statBefore.startTimeTicks !== statAfter.startTimeTicks) continue;
      records.push({ pid, args, ...statAfter, processCwd, locks });
    } catch {
      // Processes can exit or revoke access while /proc is being sampled.
    }
  }
  return records;
}

function inspectHostRelease(host, options = {}) {
  let hostRunning = false;
  try {
    hostRunning = sameProcess(host, readProcessIdentity(host.pid, options));
  } catch (error) {
    if (error?.code !== "ENOENT" && error?.code !== "ESRCH") return false;
  }
  let activeKeys;
  try {
    activeKeys = readActiveLockKeys(options);
  } catch {
    return false;
  }
  return !hostRunning && sortedLockKeys(host).every(key => !activeKeys.has(key));
}

function runWorker(operation, data) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: { operation, data } });
    let settled = false;
    worker.once("message", result => {
      settled = true;
      if (result.error) reject(new Error(result.error));
      else resolve(result.value);
    });
    worker.once("error", error => {
      settled = true;
      reject(error);
    });
    worker.once("exit", code => {
      if (!settled && code !== 0) reject(new Error(`Process inspection worker exited with code ${code}`));
    });
  });
}

function snapshotProcessesInWorker() {
  return runWorker("snapshotProcesses");
}

function inspectHostReleaseInWorker(host) {
  return runWorker("inspectHostRelease", host);
}

class ProcessInspector {
  constructor({
    currentPid = process.pid,
    takeSnapshot = snapshotProcessesInWorker,
    inspectRelease = inspectHostReleaseInWorker,
  } = {}) {
    this.currentPid = currentPid;
    this.takeSnapshot = takeSnapshot;
    this.inspectRelease = inspectRelease;
  }

  async findCandidateHosts() {
    if (process.platform !== "linux") return [];
    return discoverCandidateHosts(await this.takeSnapshot(), this.currentPid);
  }

  async isHostReleased(host) {
    return this.inspectRelease(host);
  }
}

if (!isMainThread) {
  try {
    const value = workerData?.operation === "snapshotProcesses"
      ? snapshotProcesses()
      : inspectHostRelease(workerData.data);
    parentPort.postMessage({ value });
  } catch (error) {
    parentPort.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
}

module.exports = {
  ProcessInspector,
  discoverCandidateHosts,
  inspectHostRelease,
  inspectHostReleaseInWorker,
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
};
