"use strict";

const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { access } = require("node:fs/promises");
const { constants } = require("node:fs");
const { userInfo } = require("node:os");
const { validateShutdownCommand } = require("./shutdown-command");

class ShutdownSetup {
  constructor({ run = promisify(execFile), checkAccess = access, username = userInfo().username } = {}) {
    this.run = run;
    this.checkAccess = checkAccess;
    this.username = username;
  }

  async check(command) {
    try {
      const [executable, ...args] = validateShutdownCommand(command);
      if (executable === "/usr/bin/sudo" || executable === "sudo") {
        if (args[0] !== "-n" || !args[1]?.startsWith("/")) {
          throw new Error("Use sudo -n followed by an absolute executable path in shutdownCommand.");
        }
        // Listing permissions never executes the power-off command. Ignore cached credentials.
        const options = {
          timeout: 5_000, maxBuffer: 16_384, encoding: "utf8", env: { ...process.env, LC_ALL: "C" },
        };
        const allowed = await this.run(executable, ["-n", "-k", "-l", "--", ...args.slice(1)], options);
        const listing = await this.run(executable, ["-n", "-k", "-ll"], options);
        // sudo -l alone can succeed for a password-protected command when some
        // unrelated command has NOPASSWD. Require an explicit passwordless rule.
        const resolved = allowed.stdout.trim();
        let passwordless = false;
        for (const entry of listing.stdout.split("Sudoers entry:").slice(1)) {
          const users = entry.match(/RunAsUsers:\s*([^\n]+)/)?.[1].split(/,\s*/);
          const commands = entry.split("Commands:")[1]?.trim().split("\n").map(line => line.trim()) || [];
          if (users?.some(user => ["root", "#0", "ALL"].includes(user.trim()))) {
            if (commands.some(value => value === resolved || value === "ALL")) {
              passwordless = /Options:[^\n]*!authenticate/.test(entry);
            } else if (commands.some(value => /[*?\[!]/.test(value))) {
              // An unparsed later wildcard/negation might override the exact rule.
              passwordless = false;
            }
          }
        }
        if (!passwordless) {
          throw new Error("Cannot verify a passwordless sudo rule for this command. Add the exact NOPASSWD rule shown in setup instructions.");
        }
      } else {
        // Custom commands own their non-interactive authorization.
        await this.checkAccess(executable, constants.X_OK);
      }
      return { ready: true, message: null };
    } catch (error) {
      const reason = [error.stderr?.trim(), error.stdout?.trim()].filter(Boolean).join("\n")
        || error.message;
      return { ready: false, message: `Shutdown setup required: ${reason}` };
    }
  }

  instructions() {
    return [
      "An administrator must run: sudo visudo -f /etc/sudoers.d/vm-idle-shutdown",
      "Add this rule for the default shutdown command:",
      `${this.username} ALL=(root) NOPASSWD: /usr/sbin/shutdown -h now`,
      "Validate: sudo visudo -c",
      "Then run VM Idle Shutdown: Check Shutdown Setup and enable automatic shutdown.",
      "Custom shutdown commands need their own narrowly scoped permission rule.",
    ].join("\n");
  }

  async show(vscode, output, command) {
    const result = await this.check(command);
    const message = result.ready
      ? "Shutdown setup check passed. No shutdown command was executed."
      : `${result.message}\n${this.instructions()}`;
    output.appendLine(message);
    if (result.ready) await vscode.window.showInformationMessage(message);
    else {
      output.show();
      const action = await vscode.window.showWarningMessage(message, "Copy Setup Instructions");
      if (action === "Copy Setup Instructions") await vscode.env.clipboard.writeText(this.instructions());
    }
    return result.ready;
  }
}

module.exports = { ShutdownSetup };
