"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { threadLabel, workspaceName } = require("../src/thread-display");

test("formats thread names and workspaces for the picker", () => {
  assert.equal(threadLabel({ name: " Named chat " }), "Named chat");
  assert.equal(threadLabel({ preview: "First line\nSecond line" }), "First line");
  assert.equal(threadLabel({}), "Untitled Codex chat");
  assert.equal(threadLabel({ preview: "x".repeat(101) }).length, 100);
  assert.equal(workspaceName({ cwd: "/repo/my-project" }), "my-project");
  assert.equal(workspaceName({}), "");
});
