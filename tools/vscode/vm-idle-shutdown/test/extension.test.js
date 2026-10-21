"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

test("extension wires lifecycle, commands, configuration, and controlled command failures", async context => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...platform, value: "linux" });
  context.after(() => Object.defineProperty(process, "platform", platform));
  const extensionPath = require.resolve("../src/extension");
  const dependencyPaths = {
    alarm: require.resolve("../src/alarm"),
    activity: require.resolve("../src/activity-store"),
    commands: require.resolve("../src/commands"),
    controller: require.resolve("../src/controller"),
    gceLimit: require.resolve("../src/gce-limit"),
    human: require.resolve("../src/human-activity"),
    reconnect: require.resolve("../src/reconnect-guard"),
    setup: require.resolve("../src/codex-setup"),
    shutdown: require.resolve("../src/shutdown-command"),
    status: require.resolve("../src/status-bar"),
  };
  const previous = new Map(Object.values(dependencyPaths).map(file => [file, require.cache[file]]));
  const calls = [];
  let controller;
  let startupError = null;
  class Controller {
    constructor() { controller = this; calls.push("controller"); }
    async start() { calls.push("start"); if (startupError) throw startupError; }
    configurationChanged() { calls.push("configuration-changed"); }
    resetCountdown() { calls.push("reset-countdown"); }
    dispose() { calls.push("controller-dispose"); }
  }
  class Commands {
    showTimerMenu() { calls.push("timer-menu"); }
    checkShutdownSetup() { calls.push("setup-check"); }
    showStatus() { throw new Error("status unavailable"); }
    runSafetyCheck() { calls.push("safety-check"); }
    setupCodexGuard() { calls.push("setup"); }
    restoreCodexConfiguration() { calls.push("restore"); }
    enable() { calls.push("enable"); }
    disable() { calls.push("disable"); }
  }
  class Disposable { dispose() {} }
  class Alarm extends Disposable {
    start() { calls.push("alarm-start"); }
    ownsTerminal() { return false; }
  }
  class Presenter extends Disposable {
    showDisabled() { calls.push("show-disabled"); }
    showError(message) { calls.push(["presenter-error", message]); }
    setLimitDeadline(deadlineMs) { calls.push(["limit-deadline", deadlineMs]); }
  }
  class Guard extends Disposable {
    start() { calls.push("guard-start"); }
    setLimitDeadline(deadline) { calls.push(["guard-limit", deadline]); }
  }
  class Setup { constructor() { this.stateDirectory = "/tmp/vm-idle-test"; } }
  for (const [file, exports] of [
    [dependencyPaths.alarm, { ShutdownAlarm: Alarm }],
    [dependencyPaths.activity, { ActivityStore: Disposable }],
    [dependencyPaths.commands, { ShutdownCommands: Commands }],
    [dependencyPaths.controller, { ShutdownController: Controller }],
    [dependencyPaths.gceLimit, { readGceLimitDeadline: async () => 123_456 }],
    [dependencyPaths.human, { HumanActivityMonitor: Disposable }],
    [dependencyPaths.reconnect, { ReconnectGuard: Guard }],
    [dependencyPaths.setup, { CodexSetup: Setup }],
    [dependencyPaths.shutdown, { ShutdownCommand: Disposable }],
    [dependencyPaths.status, { StatusBarPresenter: Presenter }],
  ]) require.cache[file] = { id: file, filename: file, loaded: true, exports };

  const registered = new Map();
  let configurationListener;
  const output = { appendLine: message => calls.push(["output", message]), dispose() {} };
  const vscode = {
    commands: {
      registerCommand(name, callback) { registered.set(name, callback); return new Disposable(); },
      executeCommand: async (...args) => calls.push(args),
    },
    window: {
      createOutputChannel: () => output,
      showErrorMessage: async message => calls.push(["window-error", message]),
    },
    workspace: {
      onDidChangeConfiguration(callback) { configurationListener = callback; return new Disposable(); },
    },
  };
  const Module = require("node:module");
  const originalLoad = Module._load;
  Module._load = function(request, parent, isMain) {
    if (request === "vscode") return vscode;
    return originalLoad.call(this, request, parent, isMain);
  };
  context.after(() => {
    Module._load = originalLoad;
    delete require.cache[extensionPath];
    for (const [file, cached] of previous) {
      if (cached) require.cache[file] = cached;
      else delete require.cache[file];
    }
  });

  const { activate, deactivate } = require("../src/extension");
  const extensionContext = { globalStorageUri: { fsPath: "/tmp/vm-idle-test" }, subscriptions: [] };
  activate(extensionContext);
  await new Promise(resolve => setImmediate(resolve));
  await registered.get("vmIdleShutdown.runSafetyCheck")();
  await registered.get("vmIdleShutdown.showStatus")();
  await registered.get("vmIdleShutdown.resetCountdown")();
  configurationListener({ affectsConfiguration: name => name === "chatgpt.cliExecutable" });
  configurationListener({ affectsConfiguration: () => false });
  deactivate();

  await registered.get("vmIdleShutdown.showTimerMenu")();
  assert(calls.includes("timer-menu"));
  assert.equal(registered.size, 9);
  assert(calls.some(call => Array.isArray(call) && call[0] === "setContext"
    && call[1] === "vmIdleShutdown.reminderOnly" && call[2] === false));
  assert.equal(extensionContext.subscriptions.includes(controller), true);
  assert(calls.includes("start"));
  assert(calls.includes("guard-start"));
  assert(calls.some(call => Array.isArray(call) && call[0] === "guard-limit" && call[1] === 123_456));
  assert(calls.includes("safety-check"));
  assert(calls.includes("reset-countdown"));
  assert(calls.some(call => Array.isArray(call) && call[0] === "limit-deadline" && call[1] === 123_456));
  assert.equal(calls.filter(value => value === "configuration-changed").length, 1);
  assert(calls.some(call => Array.isArray(call) && call[0] === "window-error" && call[1].includes("status unavailable")));

  startupError = new Error("coordinator unavailable");
  delete require.cache[extensionPath];
  const restarted = require("../src/extension");
  restarted.activate({ globalStorageUri: { fsPath: "/tmp/vm-idle-test" }, subscriptions: [] });
  await new Promise(resolve => setImmediate(resolve));
  assert(calls.some(call => Array.isArray(call) && call[0] === "output" && call[1].includes("Startup failed")));
  assert(calls.some(call => Array.isArray(call) && call[0] === "presenter-error" && call[1] === "coordinator unavailable"));
  assert(calls.some(call => Array.isArray(call) && call[0] === "window-error" && call[1].includes("failed safely")));
});
