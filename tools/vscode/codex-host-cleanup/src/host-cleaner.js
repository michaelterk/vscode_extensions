"use strict";

const { ProcessInspector, sameCandidate } = require("./process-inspector");

const EXIT_TIMEOUT_MS = 5_000;
const POLL_INTERVAL_MS = 100;

function plural(count, singular, pluralForm = `${singular}s`) {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

async function waitForRelease(host, isReleased, {
  timeoutMs = EXIT_TIMEOUT_MS,
  pollIntervalMs = POLL_INTERVAL_MS,
  now = Date.now,
  delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
} = {}) {
  const deadline = now() + timeoutMs;
  while (!await isReleased(host) && now() < deadline) await delay(pollIntervalMs);
  return isReleased(host);
}

function hostItem(host) {
  const codexPids = host.appServers.map(appServer => appServer.pid).join(", ");
  const processCwd = host.processCwd || "unavailable";
  return {
    label: `$(window) VS Code host ${host.pid}`,
    description: plural(host.lockCount, "held Codex writer lock"),
    detail: `Process cwd hint: ${processCwd} · Codex app-server ${plural(host.appServers.length, "process")} ${codexPids}`,
    host,
  };
}

function failureCategory(error) {
  if (error?.code === "EPERM") return "permission-denied";
  if (error?.code === "ESRCH") return "process-exited";
  if (error?.code === "ESTALE") return "target-changed";
  if (error?.code === "EPIDFD") return "stable-signal-unavailable";
  if (error?.code === "ELEASE") return "safety-lease-lost";
  return "signal-failed";
}

function summarizeFailures(failures) {
  const counts = new Map();
  for (const failure of failures) counts.set(failure.reason, (counts.get(failure.reason) || 0) + 1);
  return [...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([reason, count]) => `${reason}:${count}`)
    .join(",");
}

class CodexHostCleaner {
  constructor({
    vscode,
    output,
    cleanupLock,
    inspector = new ProcessInspector(),
    wait,
  }) {
    this.vscode = vscode;
    this.output = output;
    this.cleanupLock = cleanupLock;
    this.inspector = inspector;
    this.wait = wait || (host => waitForRelease(host, candidate => this.inspector.isHostReleased(candidate)));
  }

  async clearStaleHosts() {
    if (process.platform !== "linux") {
      await this.vscode.window.showInformationMessage("Codex Host Cleanup supports Linux workspace hosts only.");
      return { status: "unsupported" };
    }

    const lease = await this.cleanupLock.acquire();
    if (lease.status === "busy") {
      await this.vscode.window.showInformationMessage("The Codex cleanup safety lease is already held for this user on this host.");
      return { status: "busy" };
    }
    if (lease.status === "error") {
      this.output.appendLine(`${new Date().toISOString()} cleanup: failures=1 reasons=${lease.reason}:1`);
      await this.vscode.window.showWarningMessage("Codex cleanup could not acquire its safety lease. See Codex Host Cleanup output.");
      return { status: "error", reason: lease.reason };
    }

    let result;
    try {
      result = await this.#clearWithLease(lease);
    } finally {
      const released = await lease.release();
      if (released?.status === "error") {
        this.output.appendLine(`${new Date().toISOString()} cleanup: failures=1 reasons=${released.reason}:1`);
        await this.vscode.window.showWarningMessage("Codex cleanup finished, but its safety lease could not be released. See Codex Host Cleanup output.");
      }
    }

    // VS Code keeps nonmodal message promises pending until the user dismisses them.
    if (result.status === "clean") {
      await this.vscode.window.showInformationMessage("No other Codex hosts are holding thread writer locks.");
    } else if (result.status === "incomplete") {
      await this.vscode.window.showWarningMessage(
        `Codex cleanup was incomplete: ${plural(result.failures, "selected host")} could not be verified as stopped. See Codex Host Cleanup output.`,
      );
    } else if (result.status === "cleared") {
      await this.vscode.window.showInformationMessage(
        `Stopped ${plural(result.stopped, "selected Codex host")} and verified ${plural(result.releasedLocks, "writer lock")} released.`,
      );
    }
    return result;
  }

  async #clearWithLease(lease) {
    const hosts = await this.inspector.findCandidateHosts();
    if (!hosts.length) return { status: "clean" };

    const picked = await this.vscode.window.showQuickPick(hosts.map(hostItem), {
      canPickMany: true,
      ignoreFocusOut: true,
      title: "Select other lock-holding Codex hosts",
      placeHolder: "Active windows can appear here; select only hosts you intend to stop",
    });
    if (!picked?.length) return { status: "cancelled" };

    const selectedHosts = picked.map(item => item.host);
    const lockCount = selectedHosts.reduce((total, host) => total + host.lockCount, 0);
    const action = `Stop ${plural(selectedHosts.length, "Host")}`;
    const hostPids = selectedHosts.map(host => host.pid).join(", ");
    const selection = await this.vscode.window.showWarningMessage(
      `Stop ${plural(selectedHosts.length, "selected VS Code host")} holding ${plural(lockCount, "Codex writer lock")}?`,
      {
        modal: true,
        detail: `Host PIDs: ${hostPids}. SIGTERM only. Active Codex turns and extension work in those windows will stop; this window is preserved.`,
      },
      action,
    );
    if (selection !== action) return { status: "cancelled" };

    const failures = [];
    const signaled = [];
    for (const selected of selectedHosts) {
      try {
        const current = await lease.signal(selected, async () => {
          const currentHosts = await this.inspector.findCandidateHosts();
          return currentHosts.find(host => sameCandidate(host, selected));
        });
        signaled.push(current);
      } catch (error) {
        failures.push({ pid: selected.pid, reason: failureCategory(error) });
      }
    }

    const settled = await Promise.all(signaled.map(async host => ({
      host,
      released: await this.wait(host),
    })));
    const released = [];
    for (const result of settled) {
      if (result.released) released.push(result.host);
      else failures.push({ pid: result.host.pid, reason: "host-or-lock-remains" });
    }

    const releasedLocks = released.reduce((total, host) => total + host.lockCount, 0);
    const reasons = failures.length ? ` reasons=${summarizeFailures(failures)}` : "";
    this.output.appendLine(
      `${new Date().toISOString()} cleanup: selected=${selectedHosts.length} stopped=${released.length} locks=${releasedLocks} failures=${failures.length}${reasons}`,
    );
    if (failures.length) {
      return {
        status: "incomplete",
        selected: selectedHosts.length,
        stopped: released.length,
        releasedLocks,
        failures: failures.length,
      };
    }

    return { status: "cleared", stopped: released.length, releasedLocks };
  }
}

module.exports = {
  CodexHostCleaner,
  failureCategory,
  hostItem,
  plural,
  summarizeFailures,
  waitForRelease,
};
