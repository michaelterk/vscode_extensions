"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

test("adds pin controls and pinned chat lists to the official Codex containers", () => {
  const root = path.join(__dirname, "..");
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(manifest.contributes.views.codexSecondaryViewContainer[0].name, "Pinned Chats");
  assert.equal(manifest.contributes.views.codexViewContainer[0].name, "Pinned Chats");
  const titles = manifest.contributes.menus["view/title"];
  assert.deepEqual(titles.slice(0, 2).map(item => item.command), [
    "codexChatPins.pinRecent",
    "codexChatPins.unpinChat",
  ]);
  assert.equal(titles.slice(0, 2).every(item => item.when.includes("chatgpt.sidebarSecondaryView")), true);
  assert.equal(titles.slice(2).every(item => item.command === "codexChatPins.refreshPinned"), true);
  assert.equal(manifest.contributes.menus["view/item/context"].length, 2);
  assert.equal(
    manifest.contributes.menus["view/item/context"].every(item => item.command === "codexChatPins.unpinPinned"),
    true,
  );
  assert.equal(manifest.contributes.commands[0].icon, "$(pin)");
  assert.equal(manifest.contributes.menus["webview/context"].length, 2);
});
