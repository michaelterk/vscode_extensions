"use strict";

const { randomUUID } = require("node:crypto");
const { HEARTBEAT_INTERVAL_MS } = require("./constants");
const { validateShutdownCommand } = require("./shutdown-command");
const { ShutdownSequence } = require("./shutdown-sequence");

const DEFAULT_SHUTDOWN_COMMAND = ["/usr/bin/sudo", "-n", "/usr/sbin/shutdown", "-h", "now"];
const DEFAULT_COUNTDOWN_MINUTES = 60;
const GRACE_PERIOD_MS = 30 * 1_000;
const STATUS_INTERVAL_MS = 250;
const DEADLINE_REFRESH_INTERVAL_MS = 1_000;

class ShutdownController {
  constructor({
    vscode,
    activityStore,
    humanActivity,
    shutdownCommand,
    shutdownSetup,
    reconnectGuard,
    codexSetup,
    presenter,
    output,
    alarm = { updateCountdown() {}, clearCountdown() {}, playFinal: async () => {} },
    now = () => Date.now(),
    finalConfirmationDelayMs,
  }) {
    this.vscode = vscode;
    this.activityStore = activityStore;
    this.humanActivity = humanActivity;
    this.shutdownCommand = shutdownCommand;
    this.shutdownSetup = shutdownSetup;
    this.setupStatus = null;
    this.codexSetup = codexSetup;
    this.presenter = presenter;
    this.output = output;
    this.alarm = alarm;
    this.now = now;
    this.instanceId = randomUUID();
    this.heartbeatTimer = null;
    this.checkTimer = null;
    this.statusTimer = null;
    this.deadlineRefreshTimer = null;
    this.deadlineTimer = null;
    this.countdownDeadline = null;
    this.checkPromise = null;
    this.heartbeatError = null;
    this.heartbeatWritePromise = null;
    this.heartbeatWriteQueued = false;
    this.disposed = false;
    this.latest = null;
    this.lastLogKey = null;
    this.shutdownSequence = new ShutdownSequence({
      vscode,
      activityStore,
      shutdownCommand,
      reconnectGuard,
      presenter,
      output,
      alarm,
      collectSafety: (expectedIntentId) => this.collectSafety(expectedIntentId),
      configuration: () => this.configuration(),
      canContinue: () => !this.disposed,
      onReset: () => void this.check(),
      now,
      finalConfirmationDelayMs,
    });
  }

  async start() {
    await this.activityStore.initialize();
    this.humanActivity.start();
    await this.writeHeartbeat();
    this.heartbeatTimer = setInterval(() => void this.writeHeartbeat(), HEARTBEAT_INTERVAL_MS);
    try {
      if (this.configuration().shutdownMode === "immediate") {
        await this.codexSetup.removeUnusedRelayOverrides();
      } else if (await this.codexSetup.refreshRelayFiles()) {
        await this.codexSetup.activateCodexClients();
      }
    } catch (error) {
      this.output.appendLine(`Codex relay startup failed: ${error.message}`);
    }
    if (this.configuration().enabled) await this.refreshCountdown({ create: true });
    this.statusTimer = setInterval(() => this.presentLatest(), STATUS_INTERVAL_MS);
    this.deadlineRefreshTimer = setInterval(
      () => void this.refreshCountdown().catch((error) => this.failClosed(error)),
      DEADLINE_REFRESH_INTERVAL_MS,
    );
    this.scheduleChecks();
    await this.check();
  }

  configuration() {
    const config = this.vscode.workspace.getConfiguration("vmIdleShutdown");
    const configuredMinutes = Number(config.get("countdownMinutes", DEFAULT_COUNTDOWN_MINUTES));
    const countdownMinutes = Number.isFinite(configuredMinutes)
      ? Math.min(120, Math.max(60, configuredMinutes))
      : DEFAULT_COUNTDOWN_MINUTES;
    const shutdownMode = config.get("shutdownMode", "immediate");
    return {
      enabled: config.get("enabled", false),
      shutdownMode: shutdownMode === "graceful" ? "graceful" : "immediate",
      countdownDurationMs: countdownMinutes * 60_000,
      gracePeriodMs: GRACE_PERIOD_MS,
      checkIntervalMs: Math.max(5, config.get("checkIntervalSeconds", 10)) * 1_000,
      shutdownCommand: config.get("shutdownCommand", DEFAULT_SHUTDOWN_COMMAND),
    };
  }

  scheduleChecks() {
    clearInterval(this.checkTimer);
    this.checkTimer = setInterval(() => void this.check(), this.configuration().checkIntervalMs);
  }

  async refreshCountdown({ create = false } = {}) {
    if (this.disposed) return this.countdownDeadline;
    let deadline = await this.activityStore.readCountdownDeadline();
    if (deadline === null && (create || this.configuration().enabled)) {
      deadline = await this.activityStore.ensureCountdownDeadline(
        this.configuration().countdownDurationMs,
      );
    }
    if (deadline !== null && deadline !== this.countdownDeadline) {
      const previous = this.countdownDeadline;
      this.countdownDeadline = deadline;
      this.scheduleDeadline();
      if (previous !== null) {
        this.shutdownSequence.cancel("the fixed countdown was reset in another VS Code window");
        this.shutdownSequence.clearFailure();
        void this.check();
      }
    }
    this.presentLatest();
    return deadline;
  }

  scheduleDeadline() {
    clearTimeout(this.deadlineTimer);
    this.deadlineTimer = null;
    if (!this.configuration().enabled || this.countdownDeadline === null) return;
    const remainingMs = Math.max(0, this.countdownDeadline - this.now());
    if (remainingMs === 0) return;
    this.deadlineTimer = setTimeout(() => void this.check(), remainingMs);
  }

  async extendCountdown(durationMs = 60 * 60_000) {
    if (this.disposed) return;
    const deadline = await this.activityStore.readCountdownDeadline();
    await this.resetCountdown(Math.max(0, (deadline ?? this.now()) - this.now()) + durationMs);
  }

  async resetCountdown(durationMs = this.configuration().countdownDurationMs) {
    if (this.disposed) return;
    this.shutdownSequence.cancel("the status bar timer was reset");
    this.shutdownSequence.clearFailure();
    this.countdownDeadline = await this.activityStore.resetCountdownDeadline(
      durationMs,
    );
    this.scheduleDeadline();
    this.humanActivity.recordActivity();
    this.presentLatest();
    await this.check();
  }

  countdownRemainingMs() {
    if (this.countdownDeadline === null) return null;
    return Math.max(0, this.countdownDeadline - this.now());
  }

  async writeHeartbeat() {
    if (this.disposed) {
      return;
    }
    if (this.heartbeatWritePromise) {
      this.heartbeatWriteQueued = true;
      return this.heartbeatWritePromise;
    }
    this.heartbeatWritePromise = this.performHeartbeatWrites().finally(() => {
      this.heartbeatWritePromise = null;
    });
    return this.heartbeatWritePromise;
  }

  async performHeartbeatWrites() {
    do {
      this.heartbeatWriteQueued = false;
      try {
        await this.activityStore.writeWindow(this.instanceId, this.humanActivity.snapshot());
        this.heartbeatError = null;
      } catch (error) {
        this.heartbeatError = `This window cannot publish activity: ${error.message}`;
        this.presenter.showError(this.heartbeatError);
      }
    } while (this.heartbeatWriteQueued && !this.disposed);
  }

  noteActivity() {
    this.activityStore.publishShutdownInhibitor("VS Code user activity");
    if (this.configuration().shutdownMode === "graceful" && this.countdownRemainingMs() === 0) {
      this.shutdownSequence.cancel("new activity was observed in this window");
      void this.check();
    }
    void this.writeHeartbeat();
  }

  async collectSafety(expectedIntentId = null) {
    await this.writeHeartbeat();
    const expectedRelayCount = this.codexSetup.expectedRelayCount();
    const hasCodexClients = expectedRelayCount > 0;
    const relayConfigured = this.codexSetup.isConfigured();
    const snapshot = await this.activityStore.inspect({
      expectedIntentId,
      requiredHealthyProxyCount: relayConfigured ? expectedRelayCount : 0,
    });
    const blockers = [...snapshot.blockers];
    const codexBlockers = [...snapshot.codexBlockers];
    if (hasCodexClients && !relayConfigured) {
      const message = "Codex activity guard setup is required.";
      blockers.push(message);
      codexBlockers.push(message);
    }
    if (this.heartbeatError) {
      blockers.push(this.heartbeatError);
    }
    let command = null;
    try {
      command = validateShutdownCommand(this.configuration().shutdownCommand);
    } catch (error) {
      blockers.push(error.message);
    }
    const codexGuardReady = !hasCodexClients || (
      relayConfigured
      && snapshot.healthyProxyCount >= expectedRelayCount
      && !snapshot.processVerificationError
      && snapshot.unknownCodexPids.length === 0
      && codexBlockers.length === 0
    );
    return {
      ...snapshot,
      blockers: [...new Set(blockers)],
      codexBlockers: [...new Set(codexBlockers)],
      codexGuardReady,
      expectedRelayCount,
      command,
    };
  }

  async check() {
    if (this.disposed || this.shutdownSequence.shutdownIssued) {
      return this.latest;
    }
    if (this.checkPromise) {
      return this.checkPromise;
    }
    this.checkPromise = this.performCheck().catch((error) => this.failClosed(error)).finally(() => {
      this.checkPromise = null;
    });
    return this.checkPromise;
  }

  async performCheck() {
    const configuration = this.configuration();
    if (configuration.enabled) {
      await this.refreshCountdown({ create: true });
    }
    this.setupStatus = await this.shutdownSetup.check(configuration.shutdownCommand);
    const timerRemainingMs = this.countdownRemainingMs();
    const safety = configuration.shutdownMode === "graceful"
      ? await this.collectSafety()
      : {
          blockers: [],
          codexBlockers: [],
          activityToken: null,
          healthyProxyCount: 0,
          codexGuardReady: true,
        };
    let policy;
    if (!configuration.enabled) {
      this.shutdownSequence.cancel("automatic shutdown was disabled");
      policy = { mode: "disabled", remainingMs: null };
    } else if (!this.setupStatus.ready) {
      this.shutdownSequence.cancel("shutdown permission is unavailable");
      safety.blockers.unshift(this.setupStatus.message);
      policy = { mode: "setup-required", remainingMs: null };
    } else if (timerRemainingMs > 0) {
      this.shutdownSequence.cancel("the fixed countdown is still running");
      policy = { mode: "scheduled", remainingMs: timerRemainingMs };
    } else if (configuration.shutdownMode === "immediate") {
      policy = { mode: "expired", remainingMs: 0 };
    } else {
      policy = safety.blockers.length
        ? { mode: "blocked", remainingMs: null }
        : { mode: "expired", remainingMs: 0 };
      if (policy.mode !== "expired") {
        this.shutdownSequence.cancel("VS Code, Codex, or an integrated terminal is active");
      }
    }
    this.latest = { configuration, safety, policy, timerRemainingMs, checkedAt: this.now() };
    if (
      timerRemainingMs === 0
      && policy.mode === "expired"
      && !this.shutdownSequence.inProgress
      && !this.shutdownSequence.failure
    ) {
      if (configuration.shutdownMode === "immediate") {
        this.shutdownSequence.startImmediate();
      } else {
        this.shutdownSequence.start(
          configuration.gracePeriodMs,
          safety.activityToken,
          () => this.presentLatest(),
        );
      }
    }
    this.presentLatest();
    this.logState();
    return this.latest;
  }

  failClosed(error) {
    const message = error instanceof Error ? error.message : String(error);
    const configuration = this.configuration();
    const safety = {
      blockers: [`Safety evaluation failed: ${message}`],
      codexBlockers: [`Safety evaluation failed: ${message}`],
      activityToken: null,
      healthyProxyCount: 0,
      codexGuardReady: false,
    };
    const policy = { mode: configuration.enabled ? "blocked" : "disabled", remainingMs: null };
    this.shutdownSequence.cancel("safety evaluation failed");
    this.latest = {
      configuration,
      safety,
      policy,
      timerRemainingMs: this.countdownRemainingMs(),
      checkedAt: this.now(),
    };
    this.presenter.showError(message);
    this.output.appendLine(`Safety evaluation failed closed: ${message}`);
    return this.latest;
  }

  presentLatest() {
    if (!this.latest) {
      return;
    }
    const { configuration, policy, safety } = this.latest;
    const remainingMs = this.countdownRemainingMs();
    if (policy.mode === "disabled") {
      this.alarm.clearCountdown();
      this.presenter.showDisabled();
    } else if (policy.mode === "setup-required") {
      this.alarm.clearCountdown();
      this.presenter.showSetupRequired(this.setupStatus.message);
    } else if (remainingMs > 0) {
      this.alarm.updateCountdown(`fixed:${this.countdownDeadline}`, remainingMs);
      this.presenter.showScheduled(
        remainingMs,
        configuration.shutdownMode,
      );
    } else if (this.shutdownSequence.failure) {
      this.alarm.clearCountdown();
      this.presenter.showError(this.shutdownSequence.failure);
    } else if (this.shutdownSequence.active) {
      const graceRemainingMs = this.shutdownSequence.deadline - this.now();
      this.alarm.updateCountdown(
        `grace:${this.shutdownSequence.deadline}`,
        graceRemainingMs,
        { announceCurrent: true },
      );
      this.presenter.showCountdown(graceRemainingMs);
    } else if (this.shutdownSequence.confirming) {
      this.alarm.clearCountdown();
      this.presenter.showConfirming("Running shutdown checks or the shutdown command.");
    } else if (policy.mode === "blocked") {
      this.alarm.clearCountdown();
      this.presenter.showWaiting(safety.blockers[0] || "A graceful shutdown guard is not clear.");
    } else {
      this.alarm.clearCountdown();
      this.presenter.showConfirming("Starting the configured shutdown sequence.");
    }
  }

  logState() {
    const { policy, safety } = this.latest;
    const key = `${this.configuration().shutdownMode}:${policy.mode}:${safety.blockers.join("|")}`;
    if (key === this.lastLogKey) {
      return;
    }
    this.lastLogKey = key;
    const suffix = safety.blockers.length ? ` — ${safety.blockers.join("; ")}` : "";
    this.output.appendLine(`Safety state: ${policy.mode}${suffix}`);
  }

  configurationChanged() {
    this.scheduleChecks();
    this.scheduleDeadline();
    this.shutdownSequence.cancel("configuration changed");
    void this.refreshCountdown({ create: this.configuration().enabled }).then(() => this.check());
  }

  dispose() {
    this.disposed = true;
    clearInterval(this.heartbeatTimer);
    clearInterval(this.checkTimer);
    clearInterval(this.statusTimer);
    clearInterval(this.deadlineRefreshTimer);
    clearTimeout(this.deadlineTimer);
    this.shutdownSequence.cancel("extension stopped");
    this.humanActivity.dispose();
    void this.activityStore.removeWindow(this.instanceId).catch(() => {});
  }
}

module.exports = { HEARTBEAT_INTERVAL_MS, ShutdownController };
