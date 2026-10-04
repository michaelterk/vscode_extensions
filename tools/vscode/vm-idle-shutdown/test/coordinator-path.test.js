"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { coordinatorDirectory } = require("../src/coordinator-path");

test("uses one per-user runtime coordinator across VS Code profiles", () => {
  assert.equal(coordinatorDirectory({
    getuid: () => 42,
    pathExists: () => true,
  }), "/run/user/42/vm-idle-shutdown-42");
});

test("falls back to a uid-scoped temporary directory", () => {
  assert.equal(coordinatorDirectory({
    getuid: () => 42,
    pathExists: () => false,
    temporaryDirectory: () => "/tmp",
  }), "/tmp/vm-idle-shutdown-42");
});
