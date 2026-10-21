"use strict";

const { ShutdownAlarm } = require("./alarm");
const { StatusBarPresenter, formatCountdown } = require("./status-bar");

const STATE_KEY = "desktopReminder.v1";

class DesktopTimer {
  constructor({ vscode, context, presenter, alarm, now = Date.now }) {
    this.vscode = vscode;
    this.context = context;
    this.presenter = presenter;
    this.alarm = alarm;
    this.now = now;
    this.record = context.workspaceState.get(STATE_KEY, null);
    if (this.record && (!Number.isSafeInteger(this.record.deadline) || this.record.deadline <= 0
      || typeof this.record.notified !== "boolean")) this.record = null;
    this.pending = Promise.resolve();
    this.disposed = false;
    this.timer = null;
  }

  duration() {
    const minutes = Number(this.vscode.workspace.getConfiguration("vmIdleShutdown").get("countdownMinutes", 60));
    return (Number.isFinite(minutes) ? Math.min(120, Math.max(60, Math.trunc(minutes))) : 60) * 60_000;
  }

  enqueue(operation) {
    const task = this.pending.then(() => this.disposed ? undefined : operation());
    this.pending = task.catch(error => {
      this.presenter.setState("$(error) Timer error", error.message,
        new this.vscode.ThemeColor("statusBarItem.errorBackground"));
    });
    return task;
  }

  async save(record) {
    await this.context.workspaceState.update(STATE_KEY, record);
    this.record = record;
    this.present();
  }

  start() {
    this.alarm.start();
    this.present();
    this.timer = setInterval(() => { void this.tick().catch(() => {}); }, 250);
    return this.tick();
  }

  startCountdown(duration = this.duration()) {
    return this.enqueue(() => this.save({ deadline: this.now() + duration, notified: false }));
  }

  extend(minutes) {
    return this.enqueue(() => this.save({
      deadline: Math.max(this.now(), this.record?.deadline || 0) + minutes * 60_000,
      notified: false,
    }));
  }

  stop() {
    return this.enqueue(() => this.save(null));
  }

  tick() {
    this.present();
    if (!this.record || this.record.notified || this.record.deadline > this.now()) return this.pending;
    return this.enqueue(async () => {
      if (!this.record || this.record.notified || this.record.deadline > this.now()) return;
      await this.save({ ...this.record, notified: true });
      if (this.disposed) return;
      void this.alarm.playFinal();
      void this.vscode.window.showInformationMessage("Your timer reached zero.");
    });
  }

  present() {
    if (this.disposed) return;
    if (!this.record) {
      this.alarm.clearCountdown();
      this.presenter.setState("$(clock) Timer off", "Click to start a reminder timer.");
      return;
    }
    const remaining = Math.max(0, this.record.deadline - this.now());
    if (remaining > 0) {
      this.alarm.updateCountdown(`reminder:${this.record.deadline}`, remaining);
      this.presenter.setState(`$(clock) Timer ${formatCountdown(remaining)}`,
        "A reminder appears at zero. Click for timer actions.", undefined, remaining);
    } else {
      this.alarm.clearCountdown();
      this.presenter.setState("$(bell) Timer 00:00", "Timer finished. Click to start again.");
    }
  }

  async showMenu() {
    const minutes = this.duration() / 60_000;
    const items = [
      { label: this.record ? `Start over (${minutes} minutes)` : `Start timer (${minutes} minutes)`, action: "start" },
      ...[60, 30, 15].map(value => ({ label: `Extend by ${value} minutes`, action: "extend", minutes: value })),
      { label: "Remind me in 1 minute", action: "minute" },
      { label: "Stop timer", action: "stop" },
    ];
    const choice = await this.vscode.window.showQuickPick(items, { title: "Reminder Timer" });
    if (choice?.action === "start") await this.startCountdown();
    else if (choice?.action === "extend") await this.extend(choice.minutes);
    else if (choice?.action === "minute") await this.startCountdown(60_000);
    else if (choice?.action === "stop") await this.stop();
  }

  dispose() {
    this.disposed = true;
    clearInterval(this.timer);
  }
}

function activateDesktopTimer(context, vscode) {
  const output = vscode.window.createOutputChannel("Reminder Timer");
  const presenter = new StatusBarPresenter(vscode);
  presenter.item.name = "Reminder Timer";
  const alarm = new ShutdownAlarm({ vscode, presenter, output });
  const timer = new DesktopTimer({ vscode, context, presenter, alarm });
  const reminderInfo = () => vscode.window.showInformationMessage("This timer only displays reminders on this host.");
  const commands = {
    showTimerMenu: () => timer.showMenu(),
    showReminderStatus: () => timer.showMenu(),
    startReminder: () => timer.startCountdown(),
    stopReminder: () => timer.stop(),
    showStatus: () => timer.showMenu(),
    enable: () => timer.startCountdown(),
    disable: () => timer.stop(),
    resetCountdown: () => timer.startCountdown(),
    runSafetyCheck: reminderInfo,
    checkShutdownSetup: reminderInfo,
    setupCodexGuard: reminderInfo,
    restoreCodexConfiguration: reminderInfo,
  };
  context.subscriptions.push(output, presenter, alarm, timer,
    ...Object.entries(commands).map(([name, operation]) => vscode.commands.registerCommand(
      `vmIdleShutdown.${name}`, async () => {
        try { await operation(); }
        catch (error) { await vscode.window.showErrorMessage(`Reminder timer failed: ${error.message}`); }
      },
    )),
  );
  void timer.start().catch(error => vscode.window.showErrorMessage(`Reminder timer failed: ${error.message}`));
}

module.exports = { DesktopTimer, activateDesktopTimer };
