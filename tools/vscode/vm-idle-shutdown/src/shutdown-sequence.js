"use strict";

const { validateShutdownCommand } = require("./shutdown-command");
const { HEARTBEAT_INTERVAL_MS, HEARTBEAT_STALE_MS } = require("./constants");

const FINAL_CONFIRMATION_DELAY_MS = HEARTBEAT_STALE_MS + HEARTBEAT_INTERVAL_MS;
const SHUTDOWN_INTENT_ACK_DELAY_MS = HEARTBEAT_INTERVAL_MS * 2;

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

class ShutdownSequence {
  constructor({
    vscode,
    activityStore,
    shutdownCommand,
    reconnectGuard = { arm: async () => {}, cancel: async () => {} },
    presenter,
    output,
    alarm = { playFinal: async () => {} },
    collectSafety,
    configuration,
    canContinue = () => true,
    onReset,
    now = () => Date.now(),
    finalConfirmationDelayMs = FINAL_CONFIRMATION_DELAY_MS,
    shutdownIntentAckDelayMs = SHUTDOWN_INTENT_ACK_DELAY_MS,
  }) {
    this.vscode = vscode;
    this.activityStore = activityStore;
    this.shutdownCommand = shutdownCommand;
    this.reconnectGuard = reconnectGuard;
    this.presenter = presenter;
    this.output = output;
    this.alarm = alarm;
    this.collectSafety = collectSafety;
    this.configuration = configuration;
    this.canContinue = canContinue;
    this.onReset = onReset;
    this.now = now;
    this.finalConfirmationDelayMs = finalConfirmationDelayMs;
    this.shutdownIntentAckDelayMs = shutdownIntentAckDelayMs;
    this.countdown = null;
    this.confirming = false;
    this.confirmationCancelled = false;
    this.shutdownIssued = false;
    this.failure = null;
  }

  get active() {
    return Boolean(this.countdown);
  }

  get deadline() {
    return this.countdown?.deadline || null;
  }

  get inProgress() {
    return this.active || this.confirming;
  }

  start(gracePeriodMs, activityToken, onTick) {
    if (this.inProgress || this.failure || this.shutdownIssued) {
      return;
    }
    const startedAt = this.now();
    this.countdown = {
      startedAt,
      activityToken,
      deadline: startedAt + gracePeriodMs,
      timer: setTimeout(() => void this.execute(startedAt), gracePeriodMs),
      statusTimer: setInterval(onTick, 1_000),
    };
    this.output.appendLine(`Shutdown grace period started (${Math.ceil(gracePeriodMs / 1_000)} seconds).`);
    void this.vscode.window.showWarningMessage(
      `VM shutdown in ${Math.ceil(gracePeriodMs / 1_000)} seconds if all safety checks remain idle. Click the status bar timer to reset it.`,
    ).catch((error) => {
      this.output.appendLine(`Shutdown warning could not be shown: ${error.message}`);
    });
  }

  startImmediate() {
    if (this.inProgress || this.failure || this.shutdownIssued) return;
    this.confirming = true;
    this.confirmationCancelled = false;
    void this.executeImmediate();
  }

  async executeImmediate() {
    let acquired = false;
    let guardArmed = false;
    try {
      acquired = await this.activityStore.tryAcquireShutdownLock();
      if (!acquired) {
        this.resetAfterFailure("Another VS Code window owns the shutdown lock.");
        return;
      }
      const configuration = this.configuration();
      if (
        !this.canContinue()
        || this.confirmationCancelled
        || !configuration.enabled
        || configuration.shutdownMode !== "immediate"
      ) {
        await this.activityStore.releaseShutdownLock();
        this.confirming = false;
        this.onReset();
        return;
      }
      const command = validateShutdownCommand(configuration.shutdownCommand);
      guardArmed = true;
      await this.reconnectGuard.arm();
      await this.alarm.playFinal();
      const latestConfiguration = this.configuration();
      if (
        !this.canContinue()
        || this.confirmationCancelled
        || !latestConfiguration.enabled
        || latestConfiguration.shutdownMode !== "immediate"
      ) {
        await this.activityStore.releaseShutdownLock();
        this.confirming = false;
        this.onReset();
        return;
      }
      this.output.appendLine("Fixed countdown expired; executing the configured shutdown command immediately.");
      await this.shutdownCommand.run(command);
      this.confirming = false;
      this.confirmationCancelled = false;
      this.shutdownIssued = true;
      this.presenter.showConfirming("The shutdown command completed; waiting for the VM to power off.");
    } catch (error) {
      if (acquired) await this.activityStore.releaseShutdownLock().catch(() => {});
      this.confirming = false;
      this.confirmationCancelled = false;
      this.failure = error.message;
      if (guardArmed) {
        await this.cancelReconnectGuard();
        guardArmed = false;
      }
      this.presenter.showError(error.message);
      this.output.appendLine(`Shutdown command failed: ${error.message}`);
      await this.vscode.window.showErrorMessage(`VM shutdown failed: ${error.message}`);
    } finally {
      if (guardArmed && !this.shutdownIssued) await this.cancelReconnectGuard();
    }
  }

  clearFailure() {
    this.failure = null;
    this.shutdownIssued = false;
  }

  cancel(reason) {
    let cancelled = this.clearCountdown(reason);
    if (this.confirming && !this.confirmationCancelled) {
      this.confirmationCancelled = true;
      this.output.appendLine(`Final shutdown confirmation cancelled: ${reason}.`);
      cancelled = true;
    }
    return cancelled;
  }

  clearCountdown(reason) {
    if (!this.countdown) return false;
    clearTimeout(this.countdown.timer);
    clearInterval(this.countdown.statusTimer);
    this.countdown = null;
    this.output.appendLine(`Shutdown grace period cancelled: ${reason}.`);
    return true;
  }

  async execute(countdownStartedAt) {
    if (!this.countdown || this.countdown.startedAt !== countdownStartedAt) {
      return;
    }
    const activityToken = this.countdown.activityToken;
    this.clearCountdown("running final safety confirmation");
    this.confirming = true;
    this.confirmationCancelled = false;
    let acquired;
    try {
      acquired = await this.activityStore.tryAcquireShutdownLock();
    } catch (error) {
      this.resetAfterFailure(`Shutdown lock failed safely: ${error.message}`);
      this.presenter.showError(`Shutdown lock failed: ${error.message}`);
      return;
    }
    if (!acquired) {
      this.resetAfterFailure("Another VS Code window owns the shutdown confirmation lock.");
      return;
    }

    let intentId = null;
    let guardArmed = false;
    try {
      intentId = await this.activityStore.beginShutdownIntent();
      await sleep(this.shutdownIntentAckDelayMs);
      for (let sample = 0; sample < 2; sample += 1) {
        const safety = await this.collectSafety(intentId);
        if (
          !this.canContinue()
          || this.confirmationCancelled
          || !this.configuration().enabled
          || this.configuration().shutdownMode !== "graceful"
          || !this.activityStore.shutdownIntentMatches(intentId)
          || this.activityStore.hasShutdownInhibitor(intentId)
          || safety.blockers.length
          || safety.activityToken !== activityToken
        ) {
          this.output.appendLine("Final shutdown confirmation detected activity or a blocker; shutdown cancelled.");
          await this.activityStore.clearShutdownIntent(intentId);
          await this.activityStore.releaseShutdownLock();
          this.confirming = false;
          this.confirmationCancelled = false;
          this.onReset();
          return;
        }
        if (sample === 0) {
          await sleep(this.finalConfirmationDelayMs);
        }
      }

      if (
        !this.activityStore.shutdownIntentMatches(intentId)
        || this.activityStore.hasShutdownInhibitor(intentId)
        || this.confirmationCancelled
      ) {
        throw new Error("Activity inhibited shutdown after the final safety sample.");
      }
      const command = validateShutdownCommand(this.configuration().shutdownCommand);
      guardArmed = true;
      await this.reconnectGuard.arm();
      await this.alarm.playFinal();
      if (
        !this.activityStore.shutdownIntentMatches(intentId)
        || this.activityStore.hasShutdownInhibitor(intentId)
        || this.confirmationCancelled
      ) {
        throw new Error("Activity inhibited shutdown during the final alarm.");
      }
      this.output.appendLine("All final safety checks passed; executing the configured shutdown command.");
      await this.shutdownCommand.run(command);
      this.confirming = false;
      this.confirmationCancelled = false;
      this.shutdownIssued = true;
      this.presenter.showConfirming("The shutdown command completed; waiting for the VM to power off.");
    } catch (error) {
      if (intentId) {
        await this.activityStore.clearShutdownIntent(intentId).catch(() => {});
      }
      await this.activityStore.releaseShutdownLock().catch(() => {});
      this.confirming = false;
      this.confirmationCancelled = false;
      this.failure = error.message;
      if (guardArmed) {
        await this.cancelReconnectGuard();
        guardArmed = false;
      }
      this.presenter.showError(error.message);
      this.output.appendLine(`Shutdown command failed: ${error.message}`);
      await this.vscode.window.showErrorMessage(`VM shutdown failed: ${error.message}`);
      this.onReset();
    } finally {
      if (guardArmed && !this.shutdownIssued) await this.cancelReconnectGuard();
    }
  }

  async cancelReconnectGuard() {
    try { await this.reconnectGuard.cancel(); }
    catch (error) { this.output.appendLine(`Could not clear the local shutdown guard: ${error.message}`); }
  }

  resetAfterFailure(message) {
    this.failure = message;
    this.confirming = false;
    this.confirmationCancelled = false;
    this.output.appendLine(message);
    this.onReset();
  }
}

module.exports = {
  FINAL_CONFIRMATION_DELAY_MS,
  SHUTDOWN_INTENT_ACK_DELAY_MS,
  ShutdownSequence,
};
