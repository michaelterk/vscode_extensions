"use strict";

const vscode = require("vscode");

function activate(context) {
  const reminderOnly = process.platform !== "linux";
  void vscode.commands.executeCommand("setContext", "vmIdleShutdown.reminderOnly", reminderOnly);
  if (reminderOnly) return require("./desktop-timer").activateDesktopTimer(context, vscode);

  const { ActivityStore } = require("./activity-store");
  const { ShutdownAlarm } = require("./alarm");
  const { CodexSetup } = require("./codex-setup");
  const { ShutdownCommands } = require("./commands");
  const { ShutdownController } = require("./controller");
  const { readGceLimitDeadline } = require("./gce-limit");
  const { HumanActivityMonitor } = require("./human-activity");
  const { ReconnectGuard } = require("./reconnect-guard");
  const { ShutdownCommand } = require("./shutdown-command");
  const { ShutdownSetup } = require("./shutdown-setup");
  const { StatusBarPresenter } = require("./status-bar");

  const output = vscode.window.createOutputChannel("VM Idle Shutdown");
  const presenter = new StatusBarPresenter(vscode);
  const reconnectGuard = new ReconnectGuard({ vscode, output });
  const alarm = new ShutdownAlarm({ vscode, presenter, output });
  const codexSetup = new CodexSetup({ vscode, context, output });
  const activityStore = new ActivityStore({ directory: codexSetup.stateDirectory });
  let controller;
  const humanActivity = new HumanActivityMonitor({
    vscode,
    onActivity: () => controller?.noteActivity(),
    shouldTrackTerminal: terminal => !alarm.ownsTerminal(terminal),
  });
  controller = new ShutdownController({
    vscode,
    activityStore,
    humanActivity,
    shutdownCommand: new ShutdownCommand(),
    shutdownSetup: new ShutdownSetup(),
    reconnectGuard,
    codexSetup,
    presenter,
    output,
    alarm,
  });
  const commandController = new ShutdownCommands({ vscode, controller, codexSetup });

  const runCommand = (label, operation) => async () => {
    try {
      await operation();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      output.appendLine(`${label} failed: ${message}`);
      await vscode.window.showErrorMessage(`${label} failed: ${message}`);
    }
  };

  context.subscriptions.push(
    output,
    presenter,
    reconnectGuard,
    alarm,
    controller,
    vscode.commands.registerCommand(
      "vmIdleShutdown.showTimerMenu",
      runCommand("Shutdown timer menu", () => commandController.showTimerMenu()),
    ),
    vscode.commands.registerCommand(
      "vmIdleShutdown.checkShutdownSetup",
      runCommand("Shutdown setup check", () => commandController.checkShutdownSetup()),
    ),
    vscode.commands.registerCommand(
      "vmIdleShutdown.showStatus",
      runCommand("Show status", () => commandController.showStatus()),
    ),
    vscode.commands.registerCommand(
      "vmIdleShutdown.runSafetyCheck",
      runCommand("Safety check", () => commandController.runSafetyCheck()),
    ),
    vscode.commands.registerCommand(
      "vmIdleShutdown.setupCodexGuard",
      runCommand("Codex activity guard setup", () => commandController.setupCodexGuard()),
    ),
    vscode.commands.registerCommand(
      "vmIdleShutdown.restoreCodexConfiguration",
      runCommand("Codex activity guard removal", () => commandController.restoreCodexConfiguration()),
    ),
    vscode.commands.registerCommand(
      "vmIdleShutdown.enable",
      runCommand("Enable automatic shutdown", () => commandController.enable()),
    ),
    vscode.commands.registerCommand(
      "vmIdleShutdown.disable",
      runCommand("Disable automatic shutdown", () => commandController.disable()),
    ),
    vscode.commands.registerCommand(
      "vmIdleShutdown.resetCountdown",
      runCommand("Reset countdown", () => controller.resetCountdown()),
    ),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (
        event.affectsConfiguration("vmIdleShutdown")
        || event.affectsConfiguration("chatgpt.cliExecutable")
        || event.affectsConfiguration("codexUsageStatus.codexPath")
        || event.affectsConfiguration("codexChatPins.codexPath")
      ) {
        controller.configurationChanged();
      }
    }),
  );

  reconnectGuard.start();
  alarm.start();
  presenter.showDisabled();
  void readGceLimitDeadline().then(async deadlineMs => {
    if (deadlineMs !== null) {
      presenter.setLimitDeadline(deadlineMs);
      await reconnectGuard.setLimitDeadline(deadlineMs);
    }
  }).catch(error => {
    output.appendLine(`GCE runtime limit unavailable: ${error.message}`);
  });
  void controller.start().then(async () => {
    if (controller.setupStatus && !controller.setupStatus.ready) await commandController.checkShutdownSetup();
  }).catch(async (error) => {
    const message = error instanceof Error ? error.message : String(error);
    output.appendLine(`Startup failed: ${message}`);
    presenter.showError(message);
    await vscode.window.showErrorMessage(`VM Idle Shutdown failed safely: ${message}`);
  });
}

function deactivate() {}

module.exports = { activate, deactivate };
