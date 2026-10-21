"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { ShutdownCommands } = require("../src/commands");

function fixture({ guardReady, shutdownMode = "graceful" }) {
  const updates = [];
  const warnings = [];
  const messages = [];
  const executedCommands = [];
  const vscode = {
    ConfigurationTarget: { Global: "global" },
    commands: { executeCommand: async command => executedCommands.push(command) },
    workspace: {
      getConfiguration: () => ({
        update: async (key, value, target) => updates.push({ key, value, target }),
      }),
    },
    window: {
      showWarningMessage: async (message) => { warnings.push(message); },
      showInformationMessage: async (...args) => { messages.push(args); return "Reload Now"; },
    },
  };
  const controller = {
    output: { appendLine() {}, show() {} },
    shutdownSetup: { show: async () => true, check: async () => ({ ready: true }) },
    collectSafety: async () => ({ codexGuardReady: guardReady }),
    configuration: () => ({ shutdownMode }),
    configurationChanged() {},
    check: async () => {},
  };
  const codexSetup = {
    hasCodexClientExtensions: () => true,
    isConfigured: () => true,
    setup: async () => {},
    restore: async () => {},
  };
  return {
    commands: new ShutdownCommands({ vscode, controller, codexSetup }),
    updates,
    warnings,
    messages,
    executedCommands,
  };
}

test("setup enables shutdown while safety remains fail-closed until reload", async () => {
  const { commands, updates } = fixture({ guardReady: false });
  await commands.setupCodexGuard();
  assert.deepEqual(updates, [
    { key: "shutdownMode", value: "graceful", target: "global" },
    { key: "enabled", value: true, target: "global" },
  ]);
});

test("enable remains blocked until every Codex relay is attested", async () => {
  const { commands, updates, warnings } = fixture({ guardReady: false });
  await commands.enable();
  assert.deepEqual(updates, []);
  assert.equal(warnings.length, 1);
});

test("enable succeeds after Codex relay attestation", async () => {
  const { commands, updates } = fixture({ guardReady: true });
  await commands.enable();
  assert.deepEqual(updates, [{ key: "enabled", value: true, target: "global" }]);
});

test("immediate mode enables without requiring activity relays", async () => {
  const { commands, updates, warnings } = fixture({ guardReady: false, shutdownMode: "immediate" });
  await commands.enable();
  assert.deepEqual(updates, [{ key: "enabled", value: true, target: "global" }]);
  assert.deepEqual(warnings, []);
});

for (const method of ["setupCodexGuard", "restoreCodexConfiguration"]) {
  test(`${method} leaves window reload under user control`, async () => {
    const { commands, updates, messages, executedCommands } = fixture({ guardReady: false });
    await commands[method]();
    assert.equal(messages.length, 1);
    assert.equal(messages[0].length, 1, "notification must not offer a reload action");
    assert.match(messages[0][0], /Reload VS Code/);
    assert.deepEqual(executedCommands, []);
    if (method === "restoreCodexConfiguration") {
      assert.deepEqual(updates, [{ key: "enabled", value: false, target: "global" }]);
    }
  });
}

for (const action of [60, 30, 15, "shutdown", undefined]) {
  test(`timer menu handles ${action ?? "dismissal"} without changing configuration`, async () => {
    const { commands, updates } = fixture({ guardReady: true });
    const calls = [];
    commands.vscode.window.showQuickPick = async items => {
      assert.deepEqual(items.map(item => item.label), ["Extend by 60 minutes", "Extend by 30 minutes", "Extend by 15 minutes", "Shutdown now"]);
      return items.find(item => typeof action === "number"
        ? item.durationMs === action * 60_000 : item.action === action);
    };
    commands.controller.extendCountdown = async duration => calls.push(["extend", duration]);
    commands.controller.resetCountdown = async duration => calls.push(duration);
    await commands.showTimerMenu();
    assert.deepEqual(calls, typeof action === "number" ? [["extend", action * 60_000]] : action === "shutdown" ? [60_000] : []);
    assert.deepEqual(updates, []);
  });
}

for (const method of ["enable", "setupCodexGuard"]) {
  test(`${method} cannot enable shutdown before permission setup passes`, async () => {
    const { commands, updates } = fixture({ guardReady: true, shutdownMode: "immediate" });
    commands.controller.shutdownSetup.show = async () => false;
    await commands[method]();
    assert.deepEqual(updates, []);
  });
}
