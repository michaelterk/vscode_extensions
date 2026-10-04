"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { StatusBarPresenter, formatCountdown } = require("../src/status-bar");

test("formats remaining time as mm:ss through the full supported range", () => {
  assert.equal(formatCountdown(120 * 60_000), "120:00");
  assert.equal(formatCountdown(60 * 60_000), "60:00");
  assert.equal(formatCountdown(3_599_000), "59:59");
  assert.equal(formatCountdown(1), "00:01");
  assert.equal(formatCountdown(0), "00:00");
});

test("status bar click opens the timer menu and displays seconds", () => {
  const item = {
    show() {},
    dispose() {},
  };
  const vscode = {
    StatusBarAlignment: { Right: 2 },
    ThemeColor: class ThemeColor {
      constructor(id) { this.id = id; }
    },
    window: {
      createStatusBarItem: () => item,
    },
  };
  const presenter = new StatusBarPresenter(vscode);

  assert.equal(item.command, "vmIdleShutdown.showTimerMenu");
  presenter.showScheduled(90 * 60_000, "graceful", 90 * 60_000);
  assert.equal(item.text, "$(clock) VM off in 90:00");
  assert.match(item.tooltip, /When the timer reaches zero, wait for idle before shutting down/);
  assert.doesNotMatch(item.tooltip, /LIMIT/);
  assert.match(item.tooltip, /extend by 60, 30, or 15 minutes or set the timer to 60 seconds/);
  presenter.showCountdown(30_000);
  assert.equal(item.text, "$(warning) VM off in 00:30");
  presenter.dispose();
});

test("status bar colors escalate, blink, and visually flash for alarms", () => {
  let time = 1_000;
  const item = {
    show() {},
    dispose() {},
  };
  const vscode = {
    StatusBarAlignment: { Right: 2 },
    ThemeColor: class ThemeColor {
      constructor(id) { this.id = id; }
    },
    window: {
      createStatusBarItem: () => item,
    },
  };
  const presenter = new StatusBarPresenter(vscode, () => time);
  const showAt = remainingMs => presenter.showScheduled(remainingMs, "immediate", 60 * 60_000);

  showAt(15 * 60_000 + 1);
  assert.equal(item.backgroundColor, undefined);
  showAt(15 * 60_000);
  assert.equal(item.backgroundColor.id, "statusBarItem.warningBackground");
  showAt(5 * 60_000);
  assert.equal(item.backgroundColor.id, "statusBarItem.errorBackground");
  showAt(60_000);
  assert.equal(item.backgroundColor.id, "statusBarItem.errorBackground");
  showAt(59_750);
  assert.equal(item.backgroundColor, undefined);
  showAt(59_000);
  assert.equal(item.backgroundColor.id, "statusBarItem.errorBackground");

  presenter.flashAlarm();
  assert.match(item.text, /DING/);
  assert.equal(item.backgroundColor.id, "statusBarItem.warningBackground");
  presenter.flashAlarm();
  assert.equal(item.backgroundColor, undefined);
  time += 351;
  showAt(59_000);
  assert.doesNotMatch(item.text, /DING/);
  assert.equal(item.backgroundColor.id, "statusBarItem.errorBackground");
  presenter.dispose();
});

test("appends the GCE limit countdown to the current status label", () => {
  let time = Date.parse("2026-09-04T20:53:46.705Z");
  const item = {
    show() {},
    dispose() {},
  };
  const vscode = {
    StatusBarAlignment: { Right: 2 },
    ThemeColor: class ThemeColor {
      constructor(id) { this.id = id; }
    },
    window: {
      createStatusBarItem: () => item,
    },
  };
  const presenter = new StatusBarPresenter(vscode, () => time);
  presenter.setLimitDeadline(time + (4 * 60 * 60_000));
  presenter.showScheduled(60 * 60_000, "immediate", 60 * 60_000);
  assert.equal(item.text, "$(clock) VM off in 60:00 · LIMIT: 04:00:00");
  assert.match(item.tooltip, /^Shut down when the timer reaches zero\./);
  assert.doesNotMatch(item.tooltip, /immediate/);
  assert.match(item.tooltip, /Extending the timer does not extend LIMIT/);
  presenter.showScheduled(120 * 60_000, "immediate");
  assert.equal(item.text, "$(clock) VM off in 120:00 · LIMIT: 04:00:00");
  assert.match(item.tooltip, /^Shut down when the timer reaches zero\./);
  assert.match(item.tooltip, /Extending the timer does not extend LIMIT/);

  time += 61_000;
  presenter.showWaiting("Busy");
  assert.equal(item.text, "$(shield) VM waiting for idle · LIMIT: 03:58:59");

  const limitDeadline = presenter.limitDeadlineMs;
  for (const [remainingMs, expectedColor] of [
    [15 * 60_000 + 1, undefined],
    [15 * 60_000, "statusBarItem.warningBackground"],
    [5 * 60_000, "statusBarItem.errorBackground"],
    [60_000, "statusBarItem.errorBackground"],
    [59_750, undefined],
    [59_000, "statusBarItem.errorBackground"],
    [0, "statusBarItem.errorBackground"],
  ]) {
    time = limitDeadline - remainingMs;
    presenter.showScheduled(60 * 60_000, "immediate", 60 * 60_000);
    assert.equal(item.backgroundColor?.id, expectedColor, `LIMIT remaining: ${remainingMs}`);
    presenter.showDisabled();
    assert.equal(item.backgroundColor?.id, expectedColor, "LIMIT remains active with the main timer disabled");
  }

  time = limitDeadline - 59_750;
  presenter.showScheduled(5 * 60_000, "immediate", 60 * 60_000);
  assert.equal(item.backgroundColor, undefined, "LIMIT blink stays visible when the main timer is red");
  presenter.showError("Shutdown failed");
  assert.equal(item.backgroundColor.id, "statusBarItem.errorBackground", "explicit errors stay visible");

  time = limitDeadline - 15 * 60_000;
  presenter.showCountdown(59_750);
  assert.equal(item.backgroundColor, undefined, "the earlier main countdown controls blinking");
  presenter.showScheduled(5 * 60_000, "immediate", 60 * 60_000);
  assert.equal(item.backgroundColor.id, "statusBarItem.errorBackground", "the earlier main countdown controls color");

  time = limitDeadline - 59_000;
  presenter.showWaiting("Busy");
  presenter.flashAlarm();
  assert.equal(item.backgroundColor.id, "statusBarItem.warningBackground", "alarm flashes contrast with LIMIT red");
  presenter.dispose();
});
