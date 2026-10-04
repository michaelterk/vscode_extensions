"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

test("extension wires commands and configuration changes to its controller", async context => {
  const controllerPath = require.resolve("../src/controller");
  const presenterPath = require.resolve("../src/status-bar");
  const extensionPath = require.resolve("../src/extension");
  const calls = [];

  class Controller {
    constructor() { calls.push(["controller"]); }
    start() { calls.push(["start"]); }
    refresh(options) { calls.push(["refresh", options]); }
    restart() { calls.push(["restart"]); }
  }
  class Presenter {
    constructor() { calls.push(["presenter"]); }
    showDetails() { calls.push(["details"]); }
  }
  const commands = new Map();
  let changeListener;
  const vscode = {
    window: { createOutputChannel: () => ({ name: "output" }) },
    commands: { registerCommand(name, action) { commands.set(name, action); return { name }; } },
    workspace: {
      onDidChangeConfiguration(listener) { changeListener = listener; return { listener }; },
    },
  };

  const previousController = require.cache[controllerPath];
  const previousPresenter = require.cache[presenterPath];
  require.cache[controllerPath] = { id: controllerPath, filename: controllerPath, loaded: true, exports: { CodexStatusController: Controller } };
  require.cache[presenterPath] = { id: presenterPath, filename: presenterPath, loaded: true, exports: { StatusBarPresenter: Presenter } };
  const Module = require("node:module");
  const originalLoad = Module._load;
  Module._load = function(request, parent, isMain) {
    if (request === "vscode") return vscode;
    return originalLoad.call(this, request, parent, isMain);
  };
  context.after(() => {
    Module._load = originalLoad;
    delete require.cache[extensionPath];
    if (previousController) require.cache[controllerPath] = previousController; else delete require.cache[controllerPath];
    if (previousPresenter) require.cache[presenterPath] = previousPresenter; else delete require.cache[presenterPath];
  });

  const { activate, deactivate } = require("../src/extension");
  const extensionContext = { subscriptions: [] };
  activate(extensionContext);
  commands.get("codexUsageStatus.refresh")();
  commands.get("codexUsageStatus.showDetails")();
  commands.get("codexUsageStatus.restart")();
  changeListener({ affectsConfiguration: name => name === "codexUsageStatus" });
  changeListener({ affectsConfiguration: () => false });
  deactivate();

  assert.equal(extensionContext.subscriptions.length, 7);
  assert.equal(calls.filter(([name]) => name === "restart").length, 2);
  assert.equal(calls.some(([name, options]) => name === "refresh" && options.notifyOnError), true);
});
