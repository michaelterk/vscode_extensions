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

test("finds Codex on PATH and by explicit path", async context => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "codex-pins-path-"));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const name = process.platform === "win32" ? "codex.exe" : "codex";
  const target = await executableFixture(root, name);
  assert.equal(await findOnPath("codex", root), target);
  assert.equal(await findOnPath(target), target);
  assert.equal(await findOnPath(path.join(root, "missing")), null);
});

test("finds the executable bundled with the OpenAI extension", async context => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "codex-pins-bundle-"));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const name = process.platform === "win32" ? "codex.exe" : "codex";
  const target = await executableFixture(root, path.join("bin", "test-platform", name));
  assert.equal(await findBundledCodex(root), target);
  assert.equal(await findBundledCodex(""), null);
});

test("resolves configured, PATH, and bundled executables", async context => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "codex-pins-resolve-"));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const configured = await executableFixture(root, "custom-codex");
  const bundled = await executableFixture(root, path.join("extension", "bin", "platform", "codex"));
  const vscode = { extensions: { getExtension: () => ({ extensionPath: path.join(root, "extension") }) } };
  assert.equal(await resolveCodexExecutable(vscode, ` ${configured} `), configured);

  const previousPath = process.env.PATH;
  process.env.PATH = root;
  context.after(() => { process.env.PATH = previousPath; });
  assert.equal(await resolveCodexExecutable(vscode), bundled);
});

test("reports missing configured and discovered executables", async context => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "codex-pins-empty-"));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const previousPath = process.env.PATH;
  process.env.PATH = root;
  context.after(() => { process.env.PATH = previousPath; });
  const vscode = { extensions: { getExtension: () => null } };
  await assert.rejects(resolveCodexExecutable(vscode, path.join(root, "missing")), /Configured/);
  await assert.rejects(resolveCodexExecutable(vscode), /Codex CLI was not found/);
  assert.equal(await findBundledCodex(root), null);
});
