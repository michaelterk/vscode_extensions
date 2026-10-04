"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

test("wires the cleanup command and reports unexpected failures safely", async context => {
  const cleanerPath = require.resolve("../src/host-cleaner");
  const extensionPath = require.resolve("../src/extension");
  const calls = [];
  const commands = new Map();
  let fail = false;

  class Cleaner {
    async clearStaleHosts() {
      calls.push("clear");
      if (fail) throw new Error("boom");
      return { status: "clean" };
    }
  }
  const output = { appendLine: message => calls.push(["output", message]), dispose() {} };
  const vscode = {
    window: {
      createOutputChannel: () => output,
      showErrorMessage: async message => calls.push(["error", message]),
    },
    commands: {
      registerCommand(name, action) {
        commands.set(name, action);
        return { dispose() {} };
      },
    },
  };

  const previousCleaner = require.cache[cleanerPath];
  require.cache[cleanerPath] = {
    id: cleanerPath,
    filename: cleanerPath,
    loaded: true,
    exports: { CodexHostCleaner: Cleaner },
  };
  const Module = require("node:module");
  const originalLoad = Module._load;
  const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
  Module._load = function(request, parent, isMain) {
    if (request === "vscode") return vscode;
    return originalLoad.call(this, request, parent, isMain);
  };
  context.after(() => {
    Module._load = originalLoad;
    Object.defineProperty(process, "platform", originalPlatform);
    delete require.cache[extensionPath];
    if (previousCleaner) require.cache[cleanerPath] = previousCleaner;
    else delete require.cache[cleanerPath];
  });

  const { activate, deactivate } = require("../src/extension");
  const extensionContext = {
    subscriptions: [],
    globalStorageUri: { fsPath: "/extension-storage/codex-host-cleanup" },
  };
  Object.defineProperty(process, "platform", { value: "win32", configurable: true });
  await activate(extensionContext);
  Object.defineProperty(process, "platform", originalPlatform);
  assert.deepEqual(await commands.get("codexHostCleanup.clearStaleHosts")(), { status: "clean" });
  fail = true;
  assert.deepEqual(await commands.get("codexHostCleanup.clearStaleHosts")(), { status: "error" });
  deactivate();

  assert.equal(extensionContext.subscriptions.length, 2);
  assert.deepEqual(calls[0], "clear");
  assert(calls.some(call => Array.isArray(call) && call[0] === "error" && /failed safely\. See/.test(call[1])));
  assert(calls.some(call => Array.isArray(call) && call[0] === "output" && /cleanup failed: unexpected-error/.test(call[1])));
  assert.equal(calls.some(call => Array.isArray(call) && /boom/.test(call[1])), false);
});
