"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { StatusBarPresenter } = require("../src/status-bar");

const result = {
  rateLimits: {
    limitId: "codex",
    planType: "pro",
    primary: { usedPercent: 82, windowDurationMins: 300, resetsAt: 2_000_000_000 },
    secondary: { usedPercent: 20, windowDurationMins: 10_080, resetsAt: null },
  },
  rateLimitResetCredits: { availableCount: 2 },
};

function fixture(values = {}) {
  const items = [];
  const commands = [];
  const configuration = { get: (name, fallback) => values[name] ?? fallback };
  class ThemeColor { constructor(id) { this.id = id; } }
  const vscode = {
    StatusBarAlignment: { Left: 1, Right: 2 },
    ThemeColor,
    workspace: { getConfiguration: () => configuration },
    window: {
      createStatusBarItem(alignment, priority) {
        const item = { alignment, priority, show() {}, dispose() { this.disposed = true; } };
        items.push(item);
        return item;
      },
      async showWarningMessage() { return values.warningAction; },
      async showQuickPick(choices, options) { commands.push(["quickPick", choices, options]); },
    },
    commands: { async executeCommand(...args) { commands.push(args); } },
  };
  return { presenter: new StatusBarPresenter(vscode), items, commands };
}

test("presenter renders loading, usage, tooltip, severity, and recreation", () => {
  const { presenter, items } = fixture({ statusBarAlignment: "left", displayMode: "used", warningThreshold: 80 });
  assert.equal(items[0].alignment, 1);
  assert.match(presenter.item.text, /Codex usage/);

  const updatedAt = new Date("2026-08-09T12:00:00.000Z");
  presenter.showUsage(result, updatedAt);
  assert.match(presenter.item.text, /82%/);
  assert.equal(presenter.item.backgroundColor.id, "statusBarItem.warningBackground");
  assert.match(presenter.item.tooltip, /Codex usage \(pro\)/);
  assert.match(presenter.item.tooltip, /Available rate-limit resets: 2/);
  assert.match(presenter.item.tooltip, /reset time unavailable/);

  const previous = presenter.item;
  presenter.recreate();
  assert.equal(previous.disposed, true);
  assert.match(presenter.item.text, /82%/);
  presenter.dispose();
  assert.equal(presenter.item.disposed, true);
});

test("presenter exposes recovery actions and usage details", async () => {
  const refresh = fixture({ warningAction: "Refresh" });
  refresh.presenter.showError(new Error("offline"));
  assert.match(refresh.presenter.item.tooltip, /offline/);
  await refresh.presenter.showDetails();
  assert.deepEqual(refresh.commands[0], ["codexUsageStatus.refresh"]);

  const settings = fixture({ warningAction: "Open Settings" });
  settings.presenter.showError("unavailable");
  await settings.presenter.showDetails();
  assert.deepEqual(settings.commands[0], ["workbench.action.openSettings", "codexUsageStatus"]);

  const usage = fixture();
  usage.presenter.showUsage(result);
  await usage.presenter.showDetails();
  assert.equal(usage.commands[0][0], "quickPick");
  assert.equal(usage.commands[0][1].length, 2);
});
