import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { extensions, root } from './extensions.mjs';

for (const [cwd, args] of [
  [root, ['--test', 'scripts/install.test.mjs']],
  ...extensions.map(item => [item.cwd, [path.join(root, 'scripts/check-extension.mjs')]]),
]) {
  const result = spawnSync(process.execPath, args, { cwd, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
