"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");

async function isExecutable(candidate) {
  try {
    await fs.access(candidate, process.platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function executableNames(command) {
  if (process.platform !== "win32" || path.extname(command)) {
    return [command];
  }
  const extensions = (process.env.PATHEXT || ".EXE;.CMD;.BAT").split(";");
  return [command, ...extensions.map((extension) => `${command}${extension.toLowerCase()}`)];
}

async function findOnPath(command, pathValue = process.env.PATH || "") {
  if (path.isAbsolute(command) || command.includes(path.sep)) {
    return (await isExecutable(command)) ? command : null;
  }

  for (const directory of pathValue.split(path.delimiter).filter(Boolean)) {
    for (const name of executableNames(command)) {
      const candidate = path.join(directory, name);
      if (await isExecutable(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

async function findBundledCodex(extensionPath) {
  if (!extensionPath) {
    return null;
  }

  const binDirectory = path.join(extensionPath, "bin");
  let platformDirectories;
  try {
    platformDirectories = await fs.readdir(binDirectory, { withFileTypes: true });
  } catch {
    return null;
  }

  const names = process.platform === "win32" ? ["codex.exe", "codex"] : ["codex"];
  for (const directory of platformDirectories.filter((entry) => entry.isDirectory())) {
    for (const name of names) {
      const candidate = path.join(binDirectory, directory.name, name);
      if (await isExecutable(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

async function resolveCodexExecutable(vscode, configuredPath = "") {
  const requested = configuredPath.trim();
  if (requested) {
    const configured = await findOnPath(requested);
    if (configured) {
      return configured;
    }
    throw new Error(`Configured Codex executable was not found: ${requested}`);
  }

  const fromPath = await findOnPath("codex");
  if (fromPath) {
    return fromPath;
  }

  const openAiExtension = vscode.extensions.getExtension("openai.chatgpt");
  const bundled = await findBundledCodex(openAiExtension?.extensionPath);
  if (bundled) {
    return bundled;
  }

  throw new Error(
    "Codex CLI was not found. Install the OpenAI Codex extension or set codexUsageStatus.codexPath.",
  );
}

module.exports = { findBundledCodex, findOnPath, resolveCodexExecutable };
