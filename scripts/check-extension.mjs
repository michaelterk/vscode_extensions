import { readdirSync, existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { extensions } from './extensions.mjs';

const extension = extensions.find(item => realpathSync(item.cwd) === realpathSync(process.cwd()));
if (!extension) throw new Error('Run this check from an extension directory, or run npm run check from the repository root.');
const mode = process.argv.slice(2);
if (mode.length > 1 || (mode.length && !['--test', '--syntax'].includes(mode[0]))) throw new Error('Expected --test, --syntax, or no arguments.');

function run(command, args) {
  const result = spawnSync(command, args, { cwd: extension.cwd, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}

if (mode[0] !== '--test') {
  for (const file of readdirSync(path.join(extension.cwd, 'src')).filter(name => name.endsWith('.js')).sort()) {
    run(process.execPath, ['--check', path.join('src', file)]);
  }
  if (existsSync(path.join(extension.cwd, 'src/lease-lock.py'))) {
    run('python3', ['-c', "compile(open('src/lease-lock.py', encoding='utf-8').read(), 'src/lease-lock.py', 'exec')"]);
  }
}

if (mode[0] !== '--syntax') {
  const coverage = extension.coverage.length ? [
    '--experimental-test-coverage', '--test-coverage-lines=90', '--test-coverage-exclude=test/**',
    ...extension.coverage.map(pattern => `--test-coverage-include=${pattern}`),
  ] : [];
  const tests = readdirSync(path.join(extension.cwd, 'test')).filter(name => name.endsWith('.test.js')).sort();
  run(process.execPath, [...coverage, '--test', '--test-concurrency=2', ...tests.map(name => path.join('test', name))]);
}
