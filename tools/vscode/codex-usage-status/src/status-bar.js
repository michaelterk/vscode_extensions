"use strict";

const { allWindows, formatPercent, severity, statusText } = require("./rate-limits");

function formatReset(timestamp) {
  if (!timestamp) {
    return "reset time unavailable";
  }
  return `resets ${new Date(timestamp * 1_000).toLocaleString()}`;
}

function planLabel(result) {
  const plan = allWindows(result).find((window) => window.planType)?.planType;
  return plan ? ` (${plan})` : "";
}

class StatusBarPresenter {
  constructor(vscode) {
    this.vscode = vscode;
    this.item = null;
    this.lastResult = null;
    this.lastUpdatedAt = null;
    this.lastError = null;
    this.recreate();
  }

  configuration() {
    return this.vscode.workspace.getConfiguration("codexUsageStatus");
  }

  recreate() {
    this.item?.dispose();
    const side = this.configuration().get("statusBarAlignment", "right");
    const alignment = side === "left"
      ? this.vscode.StatusBarAlignment.Left
      : this.vscode.StatusBarAlignment.Right;
    this.item = this.vscode.window.createStatusBarItem(alignment, 100);
    this.item.name = "Codex Usage Status";
    this.item.command = "codexUsageStatus.showDetails";
    this.item.show();
    if (this.lastResult) {
      this.showUsage(this.lastResult, this.lastUpdatedAt);
    } else if (this.lastError) {
      this.showError(this.lastError);
    } else {
      this.showLoading();
    }
  }

  showLoading() {
    this.item.text = "$(sync~spin) Codex usage";
    this.item.tooltip = "Connecting to the local Codex App Server…";
    this.item.backgroundColor = undefined;
    this.item.accessibilityInformation = { label: "Codex usage status is loading", role: "button" };
  }

  showUsage(result, updatedAt = new Date()) {
    this.lastResult = result;
    this.lastUpdatedAt = updatedAt;
    this.lastError = null;
    const config = this.configuration();
    const mode = config.get("displayMode", "remaining");
    const warningThreshold = config.get("warningThreshold", 80);
    const criticalThreshold = config.get("criticalThreshold", 95);
    const level = severity(result, warningThreshold, criticalThreshold);

    this.item.text = statusText(result, mode);
    this.item.tooltip = this.tooltip(result, updatedAt);
    this.item.backgroundColor = level === "critical"
      ? new this.vscode.ThemeColor("statusBarItem.errorBackground")
      : level === "warning"
        ? new this.vscode.ThemeColor("statusBarItem.warningBackground")
        : undefined;
    this.item.accessibilityInformation = {
      label: this.item.text.replace(/^\$\([^)]*\)\s*/, ""),
      role: "button",
    };
  }

  showError(error) {
    this.lastResult = null;
    this.lastUpdatedAt = null;
    this.lastError = error instanceof Error ? error.message : String(error);
    this.item.text = "$(warning) Codex usage unavailable";
    this.item.tooltip = `${this.lastError}\n\nClick for recovery options.`;
    this.item.backgroundColor = new this.vscode.ThemeColor("statusBarItem.warningBackground");
    this.item.accessibilityInformation = { label: "Codex usage status unavailable", role: "button" };
  }

  tooltip(result, updatedAt) {
    const lines = [`Codex usage${planLabel(result)}`];
    for (const window of allWindows(result)) {
      const bucket = window.bucketLabel === "Codex" ? "" : `${window.bucketLabel} `;
      lines.push(
        `${bucket}${window.label}: ${formatPercent(window.usedPercent)}% used, `
          + `${formatPercent(window.remainingPercent)}% remaining; ${formatReset(window.resetsAt)}`,
      );
    }
    const resetCredits = result?.rateLimitResetCredits?.availableCount;
    if (resetCredits !== null && resetCredits !== undefined) {
      lines.push(`Available rate-limit resets: ${String(resetCredits)}`);
    }
    lines.push(`Updated ${updatedAt.toLocaleTimeString()}`);
    lines.push("Click for details. Refreshes do not start a model turn.");
    return lines.join("\n");
  }

  async showDetails() {
    if (!this.lastResult) {
      const action = await this.vscode.window.showWarningMessage(
        this.lastError || "Codex usage data is not available yet.",
        "Refresh",
        "Open Settings",
      );
      if (action === "Refresh") {
        await this.vscode.commands.executeCommand("codexUsageStatus.refresh");
      } else if (action === "Open Settings") {
        await this.vscode.commands.executeCommand("workbench.action.openSettings", "codexUsageStatus");
      }
      return;
    }

    const items = allWindows(this.lastResult).map((window) => ({
      label: `${window.bucketLabel} ${window.label}: ${formatPercent(window.remainingPercent)}% remaining`,
      description: `${formatPercent(window.usedPercent)}% used`,
      detail: formatReset(window.resetsAt),
    }));
    await this.vscode.window.showQuickPick(items, {
      title: `Codex usage${planLabel(this.lastResult)}`,
      placeHolder: "Rate-limit windows are read from the local Codex App Server.",
    });
  }

  dispose() {
    this.item?.dispose();
  }
}

module.exports = { StatusBarPresenter };
