"use strict";

const { formatCountdown } = require("./status-bar");

class ShutdownCommands {
  constructor({ vscode, controller, codexSetup }) {
    this.vscode = vscode;
    this.controller = controller;
    this.codexSetup = codexSetup;
  }

  async runSafetyCheck() {
    const safety = await this.controller.collectSafety();
    const setup = await this.controller.shutdownSetup.check(this.controller.configuration().shutdownCommand);
    if (!setup.ready) safety.blockers.unshift(setup.message);
    if (safety.blockers.length) {
      await this.vscode.window.showWarningMessage(
        `Shutdown is blocked: ${safety.blockers.join(" ")}`,
      );
    } else {
      await this.vscode.window.showInformationMessage(
        "Safety check passed. No shutdown command was executed.",
      );
    }
    return safety;
  }

  async showTimerMenu() {
    const selection = await this.vscode.window.showQuickPick([
      ...[60, 30, 15].map(minutes => ({
        label: `Extend by ${minutes} minutes`, action: "extend", durationMs: minutes * 60_000,
      })),
      { label: "Shutdown now", description: "Set the timer to 60 seconds", action: "shutdown" },
    ], { title: "VM Shutdown Timer" });
    if (selection?.action === "extend") {
      await this.controller.extendCountdown(selection.durationMs);
    } else if (selection?.action === "shutdown") {
      await this.controller.resetCountdown(60_000);
    }
  }

  async showStatus() {
    const latest = await this.controller.check();
    if (!latest) {
      return;
    }
    const items = [];
    if (latest.policy.mode === "disabled") {
      items.push({ label: "$(circle-slash) Automatic shutdown disabled" });
    } else if (latest.policy.mode === "setup-required") {
      items.push({ label: "$(warning) Shutdown setup required", detail: this.controller.setupStatus.message });
    } else if (latest.timerRemainingMs > 0) {
      items.push({
        label: `$(clock) VM off in ${formatCountdown(latest.timerRemainingMs)}`,
        detail: `Mode: ${latest.configuration.shutdownMode}. Click the status bar timer to open its menu.`,
      });
    } else if (latest.configuration.shutdownMode === "graceful") {
      items.push({
        label: "$(shield) Fixed timer expired; waiting for guarded idle",
        detail: "The 00:30 countdown starts as soon as every activity guard is clear.",
      });
    } else {
      items.push({ label: "$(power) Fixed timer expired; immediate shutdown started" });
    }
    for (const blocker of latest.safety.blockers) {
      items.push({ label: "$(debug-pause) Safety blocker", detail: blocker });
    }
    items.push({
      label: `$(pulse) Healthy Codex relays: ${latest.safety.healthyProxyCount}`,
      detail: "Every active local Codex App Server must be relayed and healthy.",
    });
    await this.vscode.window.showQuickPick(items, {
      title: "VM Shutdown Timer Status",
      placeHolder: "Status only; selecting an item does not change configuration.",
    });
  }

  async checkShutdownSetup() {
    return this.controller.shutdownSetup.show(this.vscode, this.controller.output,
      this.controller.configuration().shutdownCommand);
  }

  async enable() {
    if (!await this.checkShutdownSetup()) return;
    if (this.controller.configuration().shutdownMode === "immediate") {
      await this.updateEnabled(true);
      return;
    }
    if (this.codexSetup.hasCodexClientExtensions() && !this.codexSetup.isConfigured()) {
      const selection = await this.vscode.window.showWarningMessage(
        "Codex activity guard must be set up before automatic shutdown can be enabled.",
        "Set Up",
      );
      if (selection === "Set Up") {
        await this.setupCodexGuard();
      }
      return;
    }
    const safety = await this.controller.collectSafety();
    if (!safety.codexGuardReady) {
      await this.vscode.window.showWarningMessage(
        "Automatic shutdown remains disabled until every expected Codex relay is healthy. Reload VS Code, then run the safety check and enable again.",
      );
      return;
    }
    await this.updateEnabled(true);
  }

  async disable() {
    await this.updateEnabled(false);
  }

  async updateEnabled(enabled) {
    await this.vscode.workspace.getConfiguration("vmIdleShutdown").update(
      "enabled",
      enabled,
      this.vscode.ConfigurationTarget.Global,
    );
    this.controller.configurationChanged();
    await this.controller.check();
  }

  async setupCodexGuard() {
    if (!await this.checkShutdownSetup()) return;
    await this.codexSetup.setup();
    const configuration = this.vscode.workspace.getConfiguration("vmIdleShutdown");
    await configuration.update(
      "shutdownMode",
      "graceful",
      this.vscode.ConfigurationTarget.Global,
    );
    await configuration.update(
      "enabled",
      true,
      this.vscode.ConfigurationTarget.Global,
    );
    await this.vscode.window.showInformationMessage(
      "Codex activity guard is installed, graceful shutdown is selected, and the fixed timer is enabled. Reload VS Code to start monitoring through the guard.",
    );
  }

  async restoreCodexConfiguration() {
    await this.disable();
    await this.codexSetup.restore();
    await this.vscode.window.showInformationMessage(
      "Codex executable settings were restored and automatic shutdown was disabled. Reload VS Code to finish removing the activity guard.",
    );
  }
}

module.exports = { ShutdownCommands };
