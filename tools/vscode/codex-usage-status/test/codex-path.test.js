"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { findBundledCodex, findOnPath, resolveCodexExecutable } = require("../src/codex-path");

async function executableFixture(root, relativePath) {
  const target = path.join(root, relativePath);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  return target;
}

test("finds a Codex executable on PATH", async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "codex-status-path-"));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const target = await executableFixture(root, process.platform === "win32" ? "codex.exe" : "codex");
  assert.equal(await findOnPath("codex", root), target);
});

test("finds the Codex executable bundled in the OpenAI extension", async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "codex-status-bundle-"));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const executableName = process.platform === "win32" ? "codex.exe" : "codex";
  const target = await executableFixture(root, path.join("bin", "test-platform", executableName));
  assert.equal(await findBundledCodex(root), target);
});

test("rejects missing configured executables and resolves explicit paths", async context => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "codex-status-explicit-"));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const target = await executableFixture(root, "custom-codex");
  assert.equal(await findOnPath(target), target);
  assert.equal(await findOnPath(path.join(root, "missing")), null);
  assert.equal(await resolveCodexExecutable({ extensions: { getExtension() {} } }, ` ${target} `), target);
  await assert.rejects(
    resolveCodexExecutable({ extensions: { getExtension() {} } }, path.join(root, "missing")),
    /Configured Codex executable was not found/,
  );
});

test("handles absent extension layouts and reports when Codex cannot be found", async context => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "codex-status-empty-"));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  assert.equal(await findBundledCodex(""), null);
  assert.equal(await findBundledCodex(root), null);

  const previousPath = process.env.PATH;
  process.env.PATH = root;
  context.after(() => { process.env.PATH = previousPath; });
  await assert.rejects(
    resolveCodexExecutable({ extensions: { getExtension: () => null } }),
    /Codex CLI was not found/,
  );
});
