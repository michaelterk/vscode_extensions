"use strict";

const WARNING_THRESHOLD_MS = 15 * 60_000;
const ERROR_THRESHOLD_MS = 5 * 60_000;
const BLINK_THRESHOLD_MS = 60_000;
const BLINK_INTERVAL_MS = 500;
const FLASH_DURATION_MS = 350;

function formatDuration(milliseconds) {
  const totalMinutes = Math.max(0, Math.ceil(milliseconds / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours ? `${hours}h ${minutes}m` : `${minutes}m`;
}

function formatCountdown(milliseconds, includeHours = false) {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1_000));
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = includeHours ? Math.floor(totalSeconds / 60) % 60 : Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const prefix = includeHours ? `${String(hours).padStart(2, "0")}:` : "";
  return `${prefix}${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

class StatusBarPresenter {
  constructor(vscode, now = () => Date.now()) {
    this.vscode = vscode;
    this.now = now;
    this.flashUntil = 0;
    this.flashCount = 0;
    this.limitDeadlineMs = null;
    this.baseState = { text: "", tooltip: "", backgroundColor: undefined, countdownRemainingMs: Infinity };
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
    this.item.command = "vmIdleShutdown.showTimerMenu";
    this.item.name = "VM Idle Shutdown";
    this.item.show();
  }

  showDisabled() {
    this.setState(
      "$(power) VM shutdown off",
      "Automatic VM shutdown is disabled. Click to open the timer menu.",
      undefined,
    );
  }

  showScheduled(remainingMs, shutdownMode) {
    const remaining = formatCountdown(remainingMs);
    const behavior = shutdownMode === "graceful"
      ? "When the timer reaches zero, wait for idle before shutting down."
      : "Shut down when the timer reaches zero.";
    this.setState(
      `$(clock) VM off in ${remaining}`,
      `${behavior} Click to extend by 60, 30, or 15 minutes or set the timer to 60 seconds.`,
      undefined,
      remainingMs,
    );
  }

  showWaiting(summary) {
    this.setState(
      "$(shield) VM waiting for idle",
      `${summary}\nClick to open the timer menu.`,
      undefined,
    );
  }

  showCountdown(remainingMs) {
    const remaining = formatCountdown(remainingMs);
    this.setState(
      `$(warning) VM off in ${remaining}`,
      "Graceful shutdown countdown. Activity cancels this 30-second countdown. Click to open the timer menu.",
      undefined,
      remainingMs,
    );
  }

  showConfirming(summary) {
    this.setState(
      "$(sync~spin) Checking VM shutdown",
      `${summary}\nClick to open the timer menu.`,
      undefined,
    );
  }

  showSetupRequired(message) {
    this.setState("$(warning) VM shutdown: Setup required",
      `${message}\nRun VM Idle Shutdown: Check Shutdown Setup for administrator instructions.`,
      new this.vscode.ThemeColor("statusBarItem.warningBackground"));
  }

  showError(message) {
    this.setState(
      "$(error) VM shutdown error",
      `${message}\nClick to open the timer menu and try again.`,
      new this.vscode.ThemeColor("statusBarItem.errorBackground"),
    );
  }

  countdownBackground(remainingMs) {
    if (remainingMs <= BLINK_THRESHOLD_MS) {
      const blinkOn = Math.floor(Math.max(0, remainingMs) / BLINK_INTERVAL_MS) % 2 === 0;
      return blinkOn
        ? new this.vscode.ThemeColor("statusBarItem.errorBackground")
        : undefined;
    }
    if (remainingMs <= ERROR_THRESHOLD_MS) {
      return new this.vscode.ThemeColor("statusBarItem.errorBackground");
    }
    if (remainingMs <= WARNING_THRESHOLD_MS) {
      return new this.vscode.ThemeColor("statusBarItem.warningBackground");
    }
    return undefined;
  }

  setState(text, tooltip, backgroundColor, countdownRemainingMs = Infinity) {
    this.baseState = { text, tooltip, backgroundColor, countdownRemainingMs };
    this.render();
  }

  setLimitDeadline(deadlineMs) {
    this.limitDeadlineMs = Number.isFinite(deadlineMs) ? deadlineMs : null;
    this.render();
  }

  limitSuffix() {
    if (this.limitDeadlineMs === null) return "";
    return ` · LIMIT: ${formatCountdown(this.limitDeadlineMs - this.now(), true)}`;
  }

  flashAlarm() {
    this.flashUntil = this.now() + FLASH_DURATION_MS;
    this.flashCount += 1;
    this.render();
  }

  render() {
    const limitSuffix = this.limitSuffix();
    const tooltip = this.baseState.tooltip + (this.limitDeadlineMs === null
      ? ""
      : "\nLIMIT is the separate GCE maximum runtime. Extending the timer does not extend LIMIT.");
    const remainingMs = Math.min(
      this.baseState.countdownRemainingMs,
      this.limitDeadlineMs === null ? Infinity : this.limitDeadlineMs - this.now(),
    );
    const backgroundColor = this.baseState.backgroundColor ?? this.countdownBackground(remainingMs);
    if (this.now() < this.flashUntil) {
      const label = this.baseState.text.slice(this.baseState.text.indexOf(" ") + 1);
      const baseId = backgroundColor?.id;
      this.item.text = `$(bell) DING · ${label}${limitSuffix}`;
      this.item.tooltip = tooltip;
      this.item.backgroundColor = this.flashCount % 2 === 0
        ? undefined
        : new this.vscode.ThemeColor(
            baseId === "statusBarItem.errorBackground"
              ? "statusBarItem.warningBackground"
              : "statusBarItem.errorBackground",
          );
      return;
    }
    this.item.text = `${this.baseState.text}${limitSuffix}`;
    this.item.tooltip = tooltip;
    this.item.backgroundColor = backgroundColor;
  }

  dispose() {
    this.item.dispose();
  }
}

module.exports = { StatusBarPresenter, formatCountdown, formatDuration };
