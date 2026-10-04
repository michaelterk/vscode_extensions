"use strict";

const path = require("node:path");

function threadLabel(thread) {
  const source = [thread.name, thread.preview].find(value => typeof value === "string" && value.trim());
  if (!source) return "Untitled Codex chat";
  const firstLine = source.trim().split(/\r?\n/, 1)[0];
  return firstLine.length > 100 ? `${firstLine.slice(0, 99)}…` : firstLine;
}

function workspaceName(thread) {
  return typeof thread.cwd === "string" && thread.cwd ? path.basename(thread.cwd) : "";
}

module.exports = { threadLabel, workspaceName };
