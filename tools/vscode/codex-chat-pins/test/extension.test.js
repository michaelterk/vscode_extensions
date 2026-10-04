"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

test("wires pin commands and configuration lifecycle", async context => {
  const controllerPath = require.resolve("../src/controller");
  const extensionPath = require.resolve("../src/extension");
  const calls = [];
  const commands = new Map();
  const providers = new Map();
  let refreshes = 0;
  let changeListener;

  class VsCodeEventEmitter {
    constructor() { this.event = () => ({ dispose() {} }); }
    fire() { refreshes += 1; }
    dispose() {}
  }

  class Controller {
    constructor() { calls.push(["controller"]); }
    pinRecent() { calls.push(["pin"]); }
    unpinChat() { calls.push(["unpin"]); }
    openPinned(thread) { calls.push(["open", thread.id]); }
    unpinPinned(thread) { calls.push(["unpin-pinned", thread.id]); }
    restart() { calls.push(["restart"]); }
    stop() { calls.push(["stop"]); }
  }
  const vscode = {
    EventEmitter: VsCodeEventEmitter,
    window: {
      createOutputChannel: () => ({ dispose() {} }),
      registerTreeDataProvider(name, provider) {
        providers.set(name, provider);
        return { dispose() {} };
      },
    },
    commands: {
      registerCommand(name, action) {
        commands.set(name, action);
        return { dispose() {} };
      },
    },
    workspace: {
      onDidChangeConfiguration(listener) {
        changeListener = listener;
        return { dispose() {} };
      },
    },
  };

  const previousController = require.cache[controllerPath];
  require.cache[controllerPath] = {
    id: controllerPath,
    filename: controllerPath,
    loaded: true,
    exports: { CodexChatPinsController: Controller },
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
    if (previousController) require.cache[controllerPath] = previousController;
    else delete require.cache[controllerPath];
  });

  const { activate, deactivate } = require("../src/extension");
  const extensionContext = { subscriptions: [] };
  activate(extensionContext);
  await commands.get("codexChatPins.pinRecent")();
  await commands.get("codexChatPins.unpinChat")();
  await commands.get("codexChatPins.openPinned")({ id: "thread-1" });
  await commands.get("codexChatPins.unpinPinned")({ thread: { id: "thread-1" } });
  commands.get("codexChatPins.refreshPinned")();
  changeListener({ affectsConfiguration: name => name === "codexChatPins.codexPath" });
  changeListener({ affectsConfiguration: () => false });
  deactivate();

  assert.equal(extensionContext.subscriptions.length, 10);
  assert.deepEqual([...providers.keys()], [
    "codexChatPins.pinnedChatsSecondary",
    "codexChatPins.pinnedChatsActivity",
  ]);
  assert.equal(refreshes, 5);
  assert.deepEqual(calls.map(call => call[0]), [
    "controller",
    "pin",
    "unpin",
    "open",
    "unpin-pinned",
    "restart",
    "stop",
  ]);
});
