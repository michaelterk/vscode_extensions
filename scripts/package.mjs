import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { extensions, root, selectExtensions } from './extensions.mjs';

try {
  const selected = process.argv.length > 2 ? selectExtensions(process.argv.slice(2)) : extensions;
  const cli = path.join(root, 'node_modules/@vscode/vsce/vsce');
  if (!existsSync(cli)) throw new Error('Run npm ci in the repository root before packaging.');
  mkdirSync(path.join(root, 'vsix'), { recursive: true });
  for (const item of selected) {
    const result = spawnSync(process.execPath, [cli, 'package', '--no-dependencies', '--skip-license', '--out', item.vsix], {
      cwd: item.cwd, stdio: 'inherit',
    });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status || 1);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
