import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { selectExtensions } from './extensions.mjs';

export function parseSelection(args) {
  const names = [];
  let profile;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--profile') {
      if (profile !== undefined || !args[index + 1] || args[index + 1].startsWith('-') || args[index + 1].includes('\0')) {
        throw new Error('--profile requires one profile name.');
      }
      profile = args[++index];
    } else {
      names.push(arg);
    }
  }
  return { selected: selectExtensions(names), profile };
}

export function codeCommand({ platform = process.platform, env = process.env, exists = existsSync } = {}) {
  if (platform !== 'win32') return { command: 'code', prefix: [], env };
  const paths = (env.PATH || env.Path || '').split(';');
  for (const entry of paths) {
    const directory = entry.replace(/^"|"$/g, '');
    if (!directory || !path.win32.isAbsolute(directory)) continue;
    if (!exists(path.win32.join(directory, 'code.cmd'))) continue;
    const installation = path.win32.dirname(directory);
    const command = path.win32.join(installation, 'Code.exe');
    const cli = path.win32.join(installation, 'resources', 'app', 'out', 'cli.js');
    if (exists(command) && exists(cli)) {
      return { command, prefix: [cli], env: { ...env, ELECTRON_RUN_AS_NODE: '1' } };
    }
  }
  throw new Error('VS Code was not found on PATH. Use Extensions: Install from VSIX… or add its bin directory to PATH.');
}

export function install(args, { exists = existsSync, run = spawnSync, resolveCode = codeCommand } = {}) {
  const { selected, profile } = parseSelection(args);
  for (const item of selected) {
    if (!exists(item.vsix)) throw new Error(`Missing ${path.basename(item.vsix)}; run npm run package -- ${item.name}.`);
  }
  const code = resolveCode();
  for (const item of selected) {
    const commandArgs = [...code.prefix, '--install-extension', item.vsix, ...(profile ? ['--profile', profile] : [])];
    const result = run(code.command, commandArgs, { stdio: 'inherit', env: code.env, shell: false });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`VS Code could not install ${item.name} (exit ${result.status ?? 'unknown'}).`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { install(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
