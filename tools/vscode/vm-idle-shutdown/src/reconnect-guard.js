"use strict";

class ReconnectGuard {
  constructor({ vscode, output }) {
    this.vscode = vscode;
    this.output = output;
    this.timer = null;
    this.sending = false;
  }

  async send(command, ...args) {
    if (this.vscode.env.remoteName !== "ssh-remote") return;
    const acknowledged = await this.vscode.commands.executeCommand(command, ...args);
    if (acknowledged !== true) throw new Error("Install VM Shutdown Client locally before enabling VM shutdown.");
  }

  start() {
    this.timer = setInterval(() => void this.heartbeat(), 1_000);
    void this.heartbeat();
  }

  async heartbeat() {
    if (this.sending) return;
    this.sending = true;
    try { await this.send("vmShutdownClient.heartbeat"); }
    catch (error) { this.output.appendLine(`Local shutdown guard unavailable: ${error.message}`); }
    finally { this.sending = false; }
  }

  arm() { return this.send("vmShutdownClient.arm"); }
  cancel() { return this.send("vmShutdownClient.cancel"); }
  setLimitDeadline(deadline) { return this.send("vmShutdownClient.setLimit", deadline); }
  dispose() { clearInterval(this.timer); }
}

module.exports = { ReconnectGuard };
