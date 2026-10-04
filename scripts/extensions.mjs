import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const extensions = [
  ['codex-usage-status', 'codex-usage-status', ['src/*.js']],
  ['codex-chat-pins', 'codex-chat-pins', ['src/*.js']],
  ['codex-host-cleanup', 'codex-host-cleanup', ['src/*.js']],
  ['vm-shutdown-client', 'vm-idle-shutdown/client', []],
  ['vm-idle-shutdown', 'vm-idle-shutdown', ['src/controller.js', 'src/extension.js', 'src/desktop-timer.js']],
].map(([name, directory, coverage]) => {
  const cwd = path.join(root, 'tools/vscode', directory);
  const manifest = JSON.parse(readFileSync(path.join(cwd, 'package.json'), 'utf8'));
  return { name, cwd, coverage, manifest, vsix: path.join(root, 'vsix', `${name}-${manifest.version}.vsix`) };
});

export function selectExtensions(names) {
  if (!names.length) throw new Error(`Choose an extension: ${extensions.map(item => item.name).join(', ')}`);
  return [...new Set(names)].map(name => {
    const item = extensions.find(extension => extension.name === name);
    if (!item) throw new Error(`Unknown extension: ${name}`);
    return item;
  });
}
