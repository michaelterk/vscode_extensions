"use strict";

const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const path = require("node:path");
const { coordinatorDirectory } = require("./coordinator-path");

const OPENAI_EXTENSION_ID = "openai.chatgpt";
const USAGE_EXTENSION_ID = "portfolio-mix-tools.codex-usage-status";
const CHAT_PINS_EXTENSION_ID = "portfolio-mix-tools.codex-chat-pins";
const CODEX_CLIENTS = [
  {
    extensionId: OPENAI_EXTENSION_ID,
    section: "chatgpt",
    setting: "cliExecutable",
    legacyOriginalKey: "chatgptCliExecutable",
  },
  {
    extensionId: USAGE_EXTENSION_ID,
    section: "codexUsageStatus",
    setting: "codexPath",
    legacyOriginalKey: "codexUsagePath",
  },
  { extensionId: CHAT_PINS_EXTENSION_ID, section: "codexChatPins", setting: "codexPath" },
];
const ORIGINAL_SETTINGS_KEY = "codexGuard.originalSettings";
const REAL_CODEX_KEY = "codexGuard.realCodexPath";

function shellQuote(value) {
  return `'${String(value).replaceAll("'", `'"'"'`)}'`;
}

async function isExecutable(filePath) {
  try {
    await fs.access(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

class CodexSetup {
  constructor({ vscode, context, output, stateDirectory = coordinatorDirectory() }) {
    this.vscode = vscode;
    this.context = context;
    this.output = output;
    this.storagePath = context.globalStorageUri.fsPath;
    this.stateDirectory = stateDirectory;
    this.launcherPath = path.join(this.storagePath, "codex-activity-relay");
  }

  hasCodexClientExtensions() {
    return this.expectedRelayCount() > 0;
  }

  expectedRelayCount() {
    return CODEX_CLIENTS
      .filter(({ extensionId }) => this.vscode.extensions.getExtension(extensionId))
      .length;
  }

  async activateCodexClients() {
    for (const { extensionId } of CODEX_CLIENTS) {
      const extension = this.vscode.extensions.getExtension(extensionId);
      if (extension && !extension.isActive) {
        await extension.activate();
      }
    }
  }

  isConfigured() {
    const checks = CODEX_CLIENTS
      .filter(({ extensionId }) => this.vscode.extensions.getExtension(extensionId))
      .map(({ section, setting }) => (
        this.vscode.workspace.getConfiguration(section).get(setting, "") === this.launcherPath
      ));
    return checks.length === 0 || checks.every(Boolean);
  }

  async refreshRelayFiles() {
    const realCodexPath = this.context.globalState.get(REAL_CODEX_KEY);
    if (!realCodexPath || !this.isConfigured()) {
      return false;
    }
    await this.writeRelayFiles(realCodexPath);
    return true;
  }

  async setup() {
    if (process.platform !== "linux") {
      throw new Error("The Codex activity relay currently supports Linux VM hosts only.");
    }
    const realCodexPath = await this.resolveRealCodexPath();
    await this.rememberOriginalSettings();
    await this.writeRelayFiles(realCodexPath);
    await this.context.globalState.update(REAL_CODEX_KEY, realCodexPath);

    for (const { extensionId, section, setting } of CODEX_CLIENTS) {
      if (!this.vscode.extensions.getExtension(extensionId)) continue;
      await this.vscode.workspace.getConfiguration(section).update(
        setting,
        this.launcherPath,
        this.vscode.ConfigurationTarget.Global,
      );
    }
    this.output.appendLine(`Codex activity relay installed at ${this.launcherPath}`);
    return { launcherPath: this.launcherPath, realCodexPath };
  }

  async restore() {
    const original = this.context.globalState.get(ORIGINAL_SETTINGS_KEY, {});
    for (const { extensionId, section, setting, legacyOriginalKey } of CODEX_CLIENTS) {
      if (!this.vscode.extensions.getExtension(extensionId)) continue;
      const modernKey = `${section}.${setting}`;
      await this.vscode.workspace.getConfiguration(section).update(
        setting,
        Object.hasOwn(original, modernKey) ? original[modernKey] : original[legacyOriginalKey],
        this.vscode.ConfigurationTarget.Global,
      );
    }
    await this.context.globalState.update(ORIGINAL_SETTINGS_KEY, undefined);
    await this.context.globalState.update(REAL_CODEX_KEY, undefined);
    this.output.appendLine("Restored Codex executable settings. Automatic shutdown remains fail-closed.");
  }

  async removeUnusedRelayOverrides() {
    const original = this.context.globalState.get(ORIGINAL_SETTINGS_KEY, {});
    let removed = false;
    for (const { extensionId, section, setting, legacyOriginalKey } of CODEX_CLIENTS) {
      if (!this.vscode.extensions.getExtension(extensionId)) continue;
      const configuration = this.vscode.workspace.getConfiguration(section);
      if (configuration.inspect(setting)?.globalValue !== this.launcherPath) continue;
      const modernKey = `${section}.${setting}`;
      const saved = Object.hasOwn(original, modernKey)
        ? original[modernKey]
        : original[legacyOriginalKey];
      await configuration.update(
        setting,
        saved === this.launcherPath ? undefined : saved,
        this.vscode.ConfigurationTarget.Global,
      );
      removed = true;
    }
    if (!removed) return false;
    await this.context.globalState.update(ORIGINAL_SETTINGS_KEY, undefined);
    await this.context.globalState.update(REAL_CODEX_KEY, undefined);
    this.output.appendLine("Removed unused Codex activity relay settings for immediate shutdown mode.");
    return true;
  }

  async rememberOriginalSettings() {
    const saved = this.context.globalState.get(ORIGINAL_SETTINGS_KEY, {});
    const original = { ...saved };
    for (const { section, setting, legacyOriginalKey } of CODEX_CLIENTS) {
      const modernKey = `${section}.${setting}`;
      if (Object.hasOwn(original, modernKey)) continue;
      original[modernKey] = legacyOriginalKey && Object.hasOwn(saved, legacyOriginalKey)
        ? saved[legacyOriginalKey]
        : this.vscode.workspace.getConfiguration(section).inspect(setting)?.globalValue;
    }
    await this.context.globalState.update(ORIGINAL_SETTINGS_KEY, original);
  }

  async resolveRealCodexPath() {
    const saved = this.context.globalState.get(REAL_CODEX_KEY);
    if (saved && saved !== this.launcherPath && await isExecutable(saved)) {
      return saved;
    }

    const configured = CODEX_CLIENTS.map(({ section, setting }) => (
      this.vscode.workspace.getConfiguration(section).get(setting, "")
    ));
    for (const candidate of configured) {
      if (candidate && candidate !== this.launcherPath && await isExecutable(candidate)) {
        return candidate;
      }
    }

    const extension = this.vscode.extensions.getExtension(OPENAI_EXTENSION_ID);
    if (extension) {
      const architecture = process.arch === "x64" ? "x86_64" : process.arch === "arm64" ? "aarch64" : process.arch;
      const candidate = path.join(
        extension.extensionPath,
        "bin",
        `linux-${architecture}`,
        "codex",
      );
      if (await isExecutable(candidate)) {
        return candidate;
      }
    }
    throw new Error("Could not locate a real Codex executable. Configure chatgpt.cliExecutable first.");
  }

  async writeRelayFiles(realCodexPath) {
    await fs.mkdir(this.storagePath, { recursive: true, mode: 0o700 });
    await fs.mkdir(this.stateDirectory, { recursive: true, mode: 0o700 });
    const installedProxy = path.join(this.storagePath, "codex-proxy.js");
    const installedMonitor = path.join(this.storagePath, "protocol-monitor.js");
    const installedConstants = path.join(this.storagePath, "constants.js");
    const installedIntent = path.join(this.storagePath, "shutdown-intent.js");
    await fs.copyFile(path.join(__dirname, "codex-proxy.js"), installedProxy);
    await fs.copyFile(path.join(__dirname, "protocol-monitor.js"), installedMonitor);
    await fs.copyFile(path.join(__dirname, "constants.js"), installedConstants);
    await fs.copyFile(path.join(__dirname, "shutdown-intent.js"), installedIntent);
    await fs.chmod(installedProxy, 0o700);
    await fs.chmod(installedMonitor, 0o600);
    await fs.chmod(installedConstants, 0o600);
    await fs.chmod(installedIntent, 0o600);

    const launcher = [
      "#!/bin/sh",
      `export VM_IDLE_SHUTDOWN_REAL_CODEX=${shellQuote(realCodexPath)}`,
      `export VM_IDLE_SHUTDOWN_PROXY_STATE_DIR=${shellQuote(this.stateDirectory)}`,
      `exec ${shellQuote(process.execPath)} ${shellQuote(installedProxy)} "$@"`,
      "",
    ].join("\n");
    const temporaryPath = `${this.launcherPath}.${process.pid}.tmp`;
    await fs.writeFile(temporaryPath, launcher, { mode: 0o700 });
    await fs.rename(temporaryPath, this.launcherPath);
  }
}

module.exports = {
  CodexSetup,
  OPENAI_EXTENSION_ID,
  ORIGINAL_SETTINGS_KEY,
  REAL_CODEX_KEY,
  USAGE_EXTENSION_ID,
  shellQuote,
};
