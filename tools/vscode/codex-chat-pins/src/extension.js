"use strict";

const vscode = require("vscode");
const { CodexChatPinsController } = require("./controller");
const { PinnedChatsProvider } = require("./pinned-chats-provider");

let controller;

function activate(context) {
  const output = vscode.window.createOutputChannel("Codex Chat Pins");
  controller = new CodexChatPinsController({ vscode, output });
  const pinnedChats = new PinnedChatsProvider({ vscode, controller, output });
  context.subscriptions.push(
    output,
    pinnedChats,
    vscode.commands.registerCommand("codexChatPins.pinRecent", async () => {
      await controller.pinRecent();
      pinnedChats.refresh();
    }),
    vscode.commands.registerCommand("codexChatPins.unpinChat", async () => {
      await controller.unpinChat();
      pinnedChats.refresh();
    }),
    vscode.commands.registerCommand("codexChatPins.openPinned", item => {
      return controller.openPinned(item?.thread ?? item);
    }),
    vscode.commands.registerCommand("codexChatPins.unpinPinned", async item => {
      await controller.unpinPinned(item?.thread ?? item);
      pinnedChats.refresh();
    }),
    vscode.commands.registerCommand("codexChatPins.refreshPinned", () => pinnedChats.refresh()),
    vscode.window.registerTreeDataProvider("codexChatPins.pinnedChatsSecondary", pinnedChats),
    vscode.window.registerTreeDataProvider("codexChatPins.pinnedChatsActivity", pinnedChats),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration("codexChatPins.codexPath")) {
        controller.restart();
        pinnedChats.refresh();
      }
    }),
  );
}

function deactivate() {
  controller?.stop();
  controller = undefined;
}

module.exports = { activate, deactivate };
