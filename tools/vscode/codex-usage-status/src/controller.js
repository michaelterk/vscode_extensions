"use strict";

const { AppServerClient } = require("./app-server-client");
const { resolveCodexExecutable } = require("./codex-path");
const { mergeRateLimitUpdate } = require("./rate-limits");

class CodexStatusController {
  constructor({
    vscode,
    presenter,
    output,
    Client = AppServerClient,
    resolveExecutable = resolveCodexExecutable,
  }) {
    this.vscode = vscode;
    this.presenter = presenter;
    this.output = output;
    this.Client = Client;
    this.resolveExecutable = resolveExecutable;
    this.client = null;
    this.latestResult = null;
    this.pollTimer = null;
    this.refreshPromise = null;
    this.disposed = false;
  }

  async start() {
    this.presenter.showLoading();
    this.schedulePolling();
    await this.refresh();
  }

  async connect() {
    if (this.client) {
      return;
    }
    const configuredPath = this.vscode.workspace
      .getConfiguration("codexUsageStatus")
      .get("codexPath", "");
    const executable = await this.resolveExecutable(this.vscode, configuredPath);
    this.output.appendLine(`Using Codex CLI: ${executable}`);

    const client = new this.Client({
      executable,
      logger: (message) => this.output.appendLine(message),
    });
    client.on("notification", (notification) => this.handleNotification(notification));
    client.on("exit", (error) => {
      if (this.client === client) {
        this.client = null;
        this.presenter.showError(error);
      }
    });
    await client.start();
    if (this.disposed) {
      client.stop();
      return;
    }
    this.client = client;
  }

  async refresh({ notifyOnError = false } = {}) {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }
    this.refreshPromise = this.performRefresh(notifyOnError).finally(() => {
      this.refreshPromise = null;
    });
    return this.refreshPromise;
  }

  async performRefresh(notifyOnError) {
    try {
      await this.connect();
      if (!this.client) {
        return;
      }
      const result = await this.client.request("account/rateLimits/read");
      this.latestResult = result;
      this.presenter.showUsage(result, new Date());
    } catch (error) {
      this.output.appendLine(`Refresh failed: ${error instanceof Error ? error.message : String(error)}`);
      this.client?.stop();
      this.client = null;
      this.presenter.showError(error);
      if (notifyOnError) {
        await this.vscode.window.showErrorMessage(
          `Could not refresh Codex usage: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  handleNotification(notification) {
    if (notification.method === "account/rateLimits/updated" && notification.params?.rateLimits) {
      this.latestResult = mergeRateLimitUpdate(this.latestResult, notification.params.rateLimits);
      this.presenter.showUsage(this.latestResult, new Date());
    } else if (notification.method === "account/updated") {
      void this.refresh();
    }
  }

  schedulePolling() {
    clearInterval(this.pollTimer);
    const seconds = this.vscode.workspace
      .getConfiguration("codexUsageStatus")
      .get("refreshIntervalSeconds", 60);
    this.pollTimer = setInterval(() => void this.refresh(), Math.max(30, seconds) * 1_000);
  }

  async restart() {
    this.client?.stop();
    this.client = null;
    this.latestResult = null;
    this.presenter.recreate();
    this.schedulePolling();
    await this.refresh({ notifyOnError: true });
  }

  dispose() {
    this.disposed = true;
    clearInterval(this.pollTimer);
    this.pollTimer = null;
    this.client?.stop();
    this.client = null;
  }
}

module.exports = { CodexStatusController };
