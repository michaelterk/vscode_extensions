"use strict";

const vscode = require("vscode");
const { CodexStatusController } = require("./controller");
const { StatusBarPresenter } = require("./status-bar");

function activate(context) {
  const output = vscode.window.createOutputChannel("Codex Usage Status");
  const presenter = new StatusBarPresenter(vscode);
  const controller = new CodexStatusController({ vscode, presenter, output });

  context.subscriptions.push(
    output,
    presenter,
    controller,
    vscode.commands.registerCommand("codexUsageStatus.refresh", () => (
      controller.refresh({ notifyOnError: true })
    )),
    vscode.commands.registerCommand("codexUsageStatus.showDetails", () => presenter.showDetails()),
    vscode.commands.registerCommand("codexUsageStatus.restart", () => controller.restart()),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("codexUsageStatus")) {
        void controller.restart();
      }
    }),
  );

  void controller.start();
}

function deactivate() {}

module.exports = { activate, deactivate };
