"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

test("adds an always-available cleanup control to both official Codex views", () => {
  const root = path.join(__dirname, "..");
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const command = manifest.contributes.commands[0];
  assert.equal(command.command, "codexHostCleanup.clearStaleHosts");
  assert.equal(command.category, "Codex");
  assert.equal(command.title, "Stop Other Lock-Holding Hosts…");
  assert.equal(command.icon, "$(clear-all)");

  for (const menu of ["view/title", "webview/context"]) {
    const contribution = manifest.contributes.menus[menu][0];
    assert.equal(contribution.command, command.command);
    assert.match(contribution.when, /chatgpt\.sidebarSecondaryView/);
    assert.match(contribution.when, /chatgpt\.sidebarView/);
  }
  assert.deepEqual(manifest.extensionKind, ["workspace"]);
});
