"use strict";

const { threadLabel, workspaceName } = require("./thread-display");

class PinnedChatsProvider {
  constructor({ vscode, controller, output }) {
    this.vscode = vscode;
    this.controller = controller;
    this.output = output;
    this.changeEmitter = new vscode.EventEmitter();
    this.onDidChangeTreeData = this.changeEmitter.event;
  }

  refresh() {
    this.changeEmitter.fire();
  }

  getTreeItem(item) {
    return item;
  }

  async getChildren(element) {
    if (element) return [];
    try {
      const service = await this.controller.ensureService();
      const threads = await service.listThreads({ isPinned: true });
      if (!threads.length) return [this.placeholder("No pinned chats")];
      return threads.map(thread => this.threadItem(thread));
    } catch (error) {
      this.output.appendLine(`Pinned list failed: ${error.message}`);
      return [this.placeholder("Unable to load pinned chats", error.message)];
    }
  }

  threadItem(thread) {
    const label = threadLabel(thread);
    const workspace = workspaceName(thread);
    const item = new this.vscode.TreeItem(label, this.vscode.TreeItemCollapsibleState.None);
    item.description = workspace;
    item.tooltip = workspace ? `${label} — ${workspace}` : label;
    item.iconPath = new this.vscode.ThemeIcon("pinned");
    item.contextValue = "codexChatPins.pinnedChat";
    item.thread = thread;
    item.command = {
      command: "codexChatPins.openPinned",
      title: "Open Pinned Chat",
      arguments: [thread],
    };
    return item;
  }

  placeholder(label, tooltip = label) {
    const item = new this.vscode.TreeItem(label, this.vscode.TreeItemCollapsibleState.None);
    item.tooltip = tooltip;
    item.contextValue = "codexChatPins.placeholder";
    return item;
  }

  dispose() {
    this.changeEmitter.dispose();
  }
}

module.exports = { PinnedChatsProvider };
