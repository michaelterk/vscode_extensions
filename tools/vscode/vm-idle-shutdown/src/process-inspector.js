"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");

const IDLE_SHELLS = new Set([
  "ash",
  "bash",
  "csh",
  "dash",
  "elvish",
  "fish",
  "ksh",
  "nu",
  "pwsh",
  "sh",
  "tcsh",
  "xonsh",
  "zsh",
]);

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function parseStat(raw) {
  const match = /^(\d+) \((.*)\) ([A-Z]) (\d+) /.exec(raw);
  if (!match) {
    return null;
  }
  return {
    pid: Number(match[1]),
    command: match[2].toLowerCase(),
    state: match[3],
    parentPid: Number(match[4]),
  };
}

function looksLikeCodexProcess(processInfo) {
  return [processInfo.command, processInfo.executable, ...(processInfo.commandArguments || [])]
    .filter(Boolean)
    .some((value) => path.basename(value).toLowerCase().includes("codex"));
}

function looksLikeRelayProcess(processInfo) {
  return (processInfo.commandArguments || [])
    .some((value) => path.basename(value).toLowerCase() === "codex-proxy.js");
}

class ProcessInspector {
  async inspect({ knownCodexPids = new Set(), knownRelayPids = new Set(), terminalRootPids = new Set() } = {}) {
    if (process.platform !== "linux") {
      return {
        busyTerminalPids: [],
        unknownCodexPids: [],
        error: "Process verification currently requires Linux.",
      };
    }

    let processes;
    try {
      processes = await this.readProcessTable();
    } catch (error) {
      return {
        busyTerminalPids: [],
        unknownCodexPids: [],
        error: `Process scan failed: ${error.message}`,
      };
    }

    const unknownCodexPids = [];
    const invalidKnownCodexPids = [];
    const invalidKnownRelayPids = [];
    const verifiedRelayPids = new Set();
    for (const pid of knownCodexPids) {
      const processInfo = processes.get(pid);
      if (!processInfo || processInfo.state === "Z" || !looksLikeCodexProcess(processInfo)) {
        invalidKnownCodexPids.push(pid);
      }
    }
    for (const pid of knownRelayPids) {
      const processInfo = processes.get(pid);
      if (!processInfo || processInfo.state === "Z" || !looksLikeRelayProcess(processInfo)) {
        invalidKnownRelayPids.push(pid);
      } else {
        verifiedRelayPids.add(pid);
      }
    }
    const isDescendantOfKnownCodex = (processInfo) => {
      const seen = new Set();
      let current = processInfo;
      while (current && !seen.has(current.pid)) {
        if (knownCodexPids.has(current.parentPid)) return true;
        seen.add(current.pid);
        current = processes.get(current.parentPid);
      }
      return false;
    };
    for (const processInfo of processes.values()) {
      if (
        looksLikeCodexProcess(processInfo)
        && !knownCodexPids.has(processInfo.pid)
        && !verifiedRelayPids.has(processInfo.pid)
        && !isDescendantOfKnownCodex(processInfo)
        && processInfo.state !== "Z"
      ) {
        unknownCodexPids.push(processInfo.pid);
      }
    }

    const children = new Map();
    for (const processInfo of processes.values()) {
      if (!children.has(processInfo.parentPid)) {
        children.set(processInfo.parentPid, []);
      }
      children.get(processInfo.parentPid).push(processInfo);
    }

    const busyTerminalPids = [];
    for (const rootPid of terminalRootPids) {
      const root = processes.get(rootPid);
      if (!root || root.state === "Z" || !IDLE_SHELLS.has(root.command)) {
        busyTerminalPids.push(rootPid);
        continue;
      }
      const pending = [...(children.get(rootPid) || [])];
      let busy = false;
      while (pending.length) {
        const descendant = pending.pop();
        if (descendant.state !== "Z") {
          busy = true;
          break;
        }
        pending.push(...(children.get(descendant.pid) || []));
      }
      if (busy) {
        busyTerminalPids.push(rootPid);
      }
    }

    return {
      busyTerminalPids,
      invalidKnownCodexPids,
      invalidKnownRelayPids,
      unknownCodexPids,
      error: null,
    };
  }

  async readProcessTable() {
    const entries = await fs.readdir("/proc", { withFileTypes: true });
    const numericEntries = entries.filter((entry) => entry.isDirectory() && /^\d+$/.test(entry.name));
    const records = await Promise.all(numericEntries.map(async (entry) => {
      try {
        const processDirectory = `/proc/${entry.name}`;
        const [rawStat, rawCommandLine, executable] = await Promise.all([
          fs.readFile(`${processDirectory}/stat`, "utf8"),
          fs.readFile(`${processDirectory}/cmdline`, "utf8").catch(() => ""),
          fs.readlink(`${processDirectory}/exe`).catch(() => ""),
        ]);
        const record = parseStat(rawStat);
        if (!record) return null;
        return {
          ...record,
          executable: executable.toLowerCase(),
          commandArguments: rawCommandLine.split("\0", 2).map((value) => value.toLowerCase()),
        };
      } catch {
        return null;
      }
    }));
    return new Map(records.filter(Boolean).map((record) => [record.pid, record]));
  }
}

module.exports = {
  IDLE_SHELLS,
  ProcessInspector,
  isProcessAlive,
  looksLikeCodexProcess,
  looksLikeRelayProcess,
  parseStat,
};
