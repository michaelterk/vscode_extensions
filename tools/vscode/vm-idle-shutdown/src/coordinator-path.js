"use strict";

const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");

function coordinatorDirectory({
  getuid = process.getuid,
  pathExists = fs.existsSync,
  temporaryDirectory = os.tmpdir,
} = {}) {
  const uid = typeof getuid === "function" ? getuid() : "unknown";
  const runtimeDirectory = `/run/user/${uid}`;
  const base = pathExists(runtimeDirectory) ? runtimeDirectory : temporaryDirectory();
  return path.join(base, `vm-idle-shutdown-${uid}`);
}

module.exports = { coordinatorDirectory };
