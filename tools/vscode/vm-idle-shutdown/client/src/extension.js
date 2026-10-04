"use strict";

const vscode = require("vscode");
const { ClientGuard } = require("./guard");

function activate(context) {
  const guard = new ClientGuard({ vscode });
  for (const [command, method] of Object.entries({ heartbeat: "heartbeat", arm: "arm", cancel: "cancel", setLimit: "setLimit" })) {
    context.subscriptions.push(vscode.commands.registerCommand(`vmShutdownClient.${command}`, (...args) => guard[method](...args)));
  }
}

module.exports = { activate };
