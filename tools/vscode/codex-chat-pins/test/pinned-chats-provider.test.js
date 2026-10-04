"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { PinnedChatsProvider } = require("../src/pinned-chats-provider");

function fixture({ threads = [], error = null } = {}) {
  const events = [];
  const logs = [];
  class EventEmitter {
    constructor() { this.event = listener => events.push(listener); }
    fire(value) { events.push(value); }
    dispose() { events.push("disposed"); }
  }
  class TreeItem {
    constructor(label, collapsibleState) {
      this.label = label;
      this.collapsibleState = collapsibleState;
    }
  }
  class ThemeIcon {
    constructor(id) { this.id = id; }
  }
  const vscode = {
    EventEmitter,
    ThemeIcon,
    TreeItem,
    TreeItemCollapsibleState: { None: 0 },
  };
  const controller = {
    async ensureService() {
      if (error) throw error;
      return { listThreads: async () => threads };
    },
  };
  const provider = new PinnedChatsProvider({
    vscode,
    controller,
    output: { appendLine: message => logs.push(message) },
  });
  return { events, logs, provider };
}

test("renders pinned chats with their workspace", async () => {
  const { provider } = fixture({
    threads: [{ id: "one", name: "Pinned work", cwd: "/repo/example-project" }],
  });
  const [item] = await provider.getChildren();
  assert.equal(item.label, "Pinned work");
  assert.equal(item.description, "example-project");
  assert.equal(item.iconPath.id, "pinned");
  assert.equal(item.contextValue, "codexChatPins.pinnedChat");
  assert.equal(item.thread.id, "one");
  assert.deepEqual(item.command, {
    command: "codexChatPins.openPinned",
    title: "Open Pinned Chat",
    arguments: [item.thread],
  });
  assert.deepEqual(await provider.getChildren(item), []);
});

test("renders empty and failure states and supports refresh", async () => {
  const empty = fixture();
  assert.equal((await empty.provider.getChildren())[0].label, "No pinned chats");
  empty.provider.refresh();
  empty.provider.dispose();
  assert.deepEqual(empty.events, [undefined, "disposed"]);

  const failed = fixture({ error: new Error("not available") });
  assert.equal((await failed.provider.getChildren())[0].label, "Unable to load pinned chats");
  assert.equal(failed.logs[0].includes("not available"), true);
});
