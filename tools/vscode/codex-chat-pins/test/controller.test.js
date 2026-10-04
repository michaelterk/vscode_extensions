"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");
const { CodexChatPinsController } = require("../src/controller");

function fixture(overrides = {}) {
  const calls = [];
  const pinned = [{ id: "pinned", name: "Pinned work", cwd: "/repo/one" }];
  const recent = [{ id: "recent", preview: "Recent work", cwd: "/repo/two" }];
  const service = {
    async listThreads({ isPinned }) {
      calls.push(["list", isPinned]);
      return isPinned ? pinned : recent;
    },
    async setPinned(id, value) {
      calls.push(["pin", id, value]);
      return { id, isPinned: value };
    },
    ...overrides.service,
  };
  class Client extends EventEmitter {
    async start() { calls.push(["client-start"]); }
    stop() { calls.push(["client-stop"]); }
  }
  const client = new Client();
  const output = { appendLine: line => calls.push(["log", line]) };
  const errors = [];
  const infos = [];
  const opened = [];
  const vscode = {
    ProgressLocation: { Window: 10 },
    workspace: {
      getConfiguration: () => ({ get: (_name, fallback) => overrides.codexPath ?? fallback }),
    },
    extensions: { getExtension: () => null },
    Uri: { parse: value => ({ value }) },
    env: {
      openExternal: async target => {
        opened.push(target.value);
        return overrides.opened !== false;
      },
    },
    window: {
      withProgress: (_options, action) => action(),
      showQuickPick: async choices => overrides.selected === false ? undefined : choices[0],
      showInformationMessage: message => infos.push(message),
      showErrorMessage: message => errors.push(message),
    },
    commands: {
      async executeCommand(name) {
        calls.push(["execute", name]);
        if (overrides.focusError) throw overrides.focusError;
      },
    },
  };
  const controller = new CodexChatPinsController({
    vscode,
    output,
    resolveExecutable: async (_vscode, configured) => {
      calls.push(["resolve", configured]);
      if (overrides.resolveError) throw overrides.resolveError;
      return "/fake/codex";
    },
    createClient: options => {
      calls.push(["create-client", options.executable]);
      return client;
    },
    createThreadService: createdClient => {
      assert.equal(createdClient, client);
      return service;
    },
  });
  return { calls, client, controller, errors, infos, opened };
}

test("connects once and resets its App Server cleanly", async () => {
  const { calls, controller } = fixture({ codexPath: "custom" });
  const [first, second] = await Promise.all([controller.ensureService(), controller.ensureService()]);
  assert.equal(first, second);
  assert.deepEqual(calls.filter(([name]) => name === "client-start"), [["client-start"]]);
  assert.deepEqual(calls.find(([name]) => name === "resolve"), ["resolve", "custom"]);
  controller.restart();
  assert.equal(calls.some(([name]) => name === "client-stop"), true);
});

test("pins a recent chat and returns focus to the official Codex list", async () => {
  const { calls, controller, infos } = fixture();
  await controller.pinRecent();
  assert.equal(calls.some(call => call[0] === "list" && call[1] === false), true);
  assert.equal(calls.some(call => call[0] === "pin" && call[1] === "recent" && call[2] === true), true);
  assert.equal(calls.some(call => call[0] === "execute" && call[1] === "chatgpt.openSidebar"), true);
  assert.equal(infos.some(message => message.includes("Pinned")), true);
  controller.stop();
});

test("unpins a selected pinned chat", async () => {
  const { calls, controller, infos } = fixture();
  await controller.unpinChat();
  assert.equal(calls.some(call => call[0] === "list" && call[1] === true), true);
  assert.equal(calls.some(call => call[0] === "pin" && call[1] === "pinned" && call[2] === false), true);
  assert.equal(infos.some(message => message.includes("Unpinned")), true);
  controller.stop();
});

test("opens a pinned chat through the official Codex deep link", async () => {
  const { controller, errors, opened } = fixture();
  await controller.openPinned({ id: "thread-1" });
  assert.deepEqual(opened, ["vscode://openai.chatgpt/local/thread-1"]);
  assert.deepEqual(errors, []);

  await controller.openPinned(null);
  assert.equal(errors.some(message => message.includes("thread ID")), true);
  controller.stop();
});

test("unpins a pinned tree item directly", async () => {
  const { calls, controller, infos } = fixture();
  await controller.unpinPinned({ id: "pinned", name: "Pinned work" });
  assert.equal(calls.some(call => call[0] === "pin" && call[1] === "pinned" && call[2] === false), true);
  assert.equal(infos.includes("Unpinned “Pinned work”."), true);
  controller.stop();
});

test("reports failed pinned chat links and direct unpins", async () => {
  const link = fixture({ opened: false });
  await link.controller.openPinned({ id: "thread-1" });
  assert.equal(link.errors.some(message => message.includes("could not open")), true);

  const unpin = fixture({ service: { setPinned: async () => { throw new Error("unpin failed"); } } });
  await unpin.controller.unpinPinned({ id: "thread-1" });
  assert.equal(unpin.errors.some(message => message.includes("unpin failed")), true);
});

test("handles cancelled and empty chat pickers", async () => {
  const cancelled = fixture({ selected: false });
  await cancelled.controller.pinRecent();
  assert.equal(cancelled.calls.some(([name]) => name === "pin"), false);
  cancelled.controller.stop();

  const emptyRecent = fixture({ service: { listThreads: async () => [] } });
  await emptyRecent.controller.pinRecent();
  assert.equal(emptyRecent.infos.includes("There are no unpinned Codex chats."), true);
  emptyRecent.controller.stop();

  const emptyPinned = fixture({ service: { listThreads: async () => [] } });
  await emptyPinned.controller.unpinChat();
  assert.equal(emptyPinned.infos.includes("There are no pinned Codex chats."), true);
  emptyPinned.controller.stop();
});

test("reports connection, listing, and update failures", async () => {
  const connection = fixture({ resolveError: new Error("missing") });
  await connection.controller.pinRecent();
  assert.equal(connection.errors.some(message => message.includes("missing")), true);

  const listing = fixture({ service: { listThreads: async () => { throw new Error("list failed"); } } });
  await listing.controller.pinRecent();
  assert.equal(listing.errors.some(message => message.includes("list failed")), true);

  const update = fixture({ service: { setPinned: async () => { throw new Error("update failed"); } } });
  await update.controller.unpinChat();
  assert.equal(update.errors.some(message => message.includes("update failed")), true);
});

test("keeps a successful pin when focusing the Codex sidebar fails", async () => {
  const current = fixture({ focusError: new Error("unavailable") });
  await current.controller.pinRecent();
  assert.equal(current.infos.some(message => message.includes("Pinned")), true);
  assert.equal(current.calls.some(call => call[0] === "log" && call[1].includes("could not be focused")), true);
  current.controller.stop();
});

test("reconnects after an unexpected App Server exit", async () => {
  const current = fixture();
  await current.controller.ensureService();
  current.client.emit("exit", new Error("gone"));
  await current.controller.ensureService();
  assert.equal(current.calls.filter(([name]) => name === "client-start").length, 2);
  current.controller.stop();
});
