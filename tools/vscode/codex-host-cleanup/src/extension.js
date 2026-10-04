"use strict";

const vscode = require("vscode");
const { CleanupLock, checkPlatformSupport, perUserLockPath } = require("./cleanup-lock");
const { CodexHostCleaner } = require("./host-cleaner");
const { ProcessInspector } = require("./process-inspector");

let cleaner;

async function activate(context) {
  const output = vscode.window.createOutputChannel("Codex Host Cleanup");
  const inspector = new ProcessInspector();
  let cleanupLock = null;
  if (process.platform === "linux") {
    try {
      cleanupLock = await checkPlatformSupport()
        ? new CleanupLock({ lockPath: perUserLockPath() })
        : { acquire: async () => ({ status: "error", reason: "platform-prerequisite-unavailable" }) };
    } catch {
      cleanupLock = { acquire: async () => ({ status: "error", reason: "lease-path-unavailable" }) };
    }
  }
  cleaner = new CodexHostCleaner({ vscode, output, cleanupLock, inspector });
  const command = vscode.commands.registerCommand("codexHostCleanup.clearStaleHosts", async () => {
    try {
      return await cleaner.clearStaleHosts();
    } catch {
      output.appendLine(`${new Date().toISOString()} cleanup failed: unexpected-error`);
      await vscode.window.showErrorMessage("Codex host cleanup failed safely. See Codex Host Cleanup output.");
      return { status: "error" };
    }
  });
  context.subscriptions.push(output, command);
}

function deactivate() {
  cleaner = undefined;
}

module.exports = { activate, deactivate };
