"use strict";

const { AppServerClient } = require("./app-server-client");
const { resolveCodexExecutable } = require("./codex-path");
const { threadLabel, workspaceName } = require("./thread-display");
const { ThreadService } = require("./thread-service");

class CodexChatPinsController {
  constructor({
    vscode,
    output,
    createClient = options => new AppServerClient(options),
    resolveExecutable = resolveCodexExecutable,
    createThreadService = client => new ThreadService(client),
  }) {
    this.vscode = vscode;
    this.output = output;
    this.createClient = createClient;
    this.resolveExecutable = resolveExecutable;
    this.createThreadService = createThreadService;
    this.client = null;
    this.service = null;
    this.connecting = null;
  }

  async ensureService() {
    if (this.service) return this.service;
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      const configuredPath = this.vscode.workspace
        .getConfiguration("codexChatPins")
        .get("codexPath", "");
      const executable = await this.resolveExecutable(this.vscode, configuredPath);
      this.output.appendLine(`Using Codex executable: ${executable}`);
      const client = this.createClient({
        executable,
        logger: message => this.output.appendLine(message),
      });
      client.on("exit", error => {
        this.output.appendLine(error.message);
        if (this.client === client) {
          this.client = null;
          this.service = null;
        }
      });
      await client.start();
      this.client = client;
      this.service = this.createThreadService(client);
      return this.service;
    })();
    try {
      return await this.connecting;
    } finally {
      this.connecting = null;
    }
  }

  pinRecent() {
    return this.chooseAndSetPinned(true);
  }

  unpinChat() {
    return this.chooseAndSetPinned(false);
  }

  async openPinned(thread) {
    try {
      if (typeof thread?.id !== "string" || !thread.id) throw new Error("A Codex thread ID is required.");
      const target = this.vscode.Uri.parse(
        `vscode://openai.chatgpt/local/${encodeURIComponent(thread.id)}`,
      );
      const opened = await this.vscode.env.openExternal(target);
      if (!opened) throw new Error("VS Code could not open the selected Codex chat.");
    } catch (error) {
      this.output.appendLine(`Open failed: ${error.message}`);
      this.vscode.window.showErrorMessage(`Codex Chat Pins: ${error.message}`);
    }
  }

  async unpinPinned(thread) {
    try {
      if (typeof thread?.id !== "string" || !thread.id) throw new Error("A Codex thread ID is required.");
      const service = await this.ensureService();
      await service.setPinned(thread.id, false);
      this.vscode.window.showInformationMessage(`Unpinned “${threadLabel(thread)}”.`);
    } catch (error) {
      this.output.appendLine(`Unpin failed: ${error.message}`);
      this.vscode.window.showErrorMessage(`Codex Chat Pins: ${error.message}`);
    }
  }

  async chooseAndSetPinned(targetPinned) {
    const action = targetPinned ? "Pin" : "Unpin";
    try {
      const service = await this.ensureService();
      const threads = await this.vscode.window.withProgress(
        { location: this.vscode.ProgressLocation.Window, title: `Loading Codex chats to ${action.toLowerCase()}` },
        () => service.listThreads({ isPinned: !targetPinned }),
      );
      if (!threads.length) {
        this.vscode.window.showInformationMessage(
          targetPinned ? "There are no unpinned Codex chats." : "There are no pinned Codex chats.",
        );
        return;
      }
      const choices = threads.map(thread => ({
        label: threadLabel(thread),
        description: workspaceName(thread),
        detail: thread.id,
        thread,
      }));
      const selected = await this.vscode.window.showQuickPick(choices, {
        title: `${action} a Codex chat`,
        placeHolder: targetPinned
          ? "Choose a chat to keep at the top for follow-up"
          : "Choose a chat to remove from the pinned list",
        matchOnDescription: true,
        matchOnDetail: true,
      });
      if (!selected) return;
      await service.setPinned(selected.thread.id, targetPinned);
      this.vscode.window.showInformationMessage(
        `${targetPinned ? "Pinned" : "Unpinned"} “${threadLabel(selected.thread)}”.`,
      );
      await this.focusCodexSidebar();
    } catch (error) {
      this.output.appendLine(`${action} failed: ${error.message}`);
      this.vscode.window.showErrorMessage(`Codex Chat Pins: ${error.message}`);
    }
  }

  async focusCodexSidebar() {
    try {
      await this.vscode.commands.executeCommand("chatgpt.openSidebar");
    } catch {
      this.output.appendLine("The official Codex sidebar could not be focused automatically.");
    }
  }

  restart() {
    this.stop();
  }

  stop() {
    this.client?.stop();
    this.client = null;
    this.service = null;
    this.connecting = null;
  }
}

module.exports = { CodexChatPinsController };
