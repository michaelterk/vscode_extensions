import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { extensions } from './extensions.mjs';
import { codeCommand, install, parseSelection } from './install.mjs';

test('installation requires valid explicit selections and never defaults to every extension', () => {
  for (const args of [[], ['all'], ['../vm-idle-shutdown'], ['--force'], ['codex-usage-status', 'unknown']]) {
    let launched = false;
    assert.throws(() => install(args, { run: () => { launched = true; } }));
    assert.equal(launched, false);
  }
  assert.deepEqual(parseSelection(['codex-usage-status', 'codex-usage-status']).selected.map(item => item.name), ['codex-usage-status']);
});

test('preflights every selected VSIX before launching any installation', () => {
  let launched = false;
  assert.throws(() => install(['codex-usage-status', 'codex-chat-pins'], {
    exists: file => !file.includes('codex-chat-pins'),
    run: () => { launched = true; },
  }), /Missing/);
  assert.equal(launched, false);
});

test('passes selected current packages and profile as literal arguments without a shell', () => {
  const calls = [];
  const profile = 'Work & music " $(ignored) %PATH%';
  install(['codex-usage-status', '--profile', profile, 'codex-chat-pins'], {
    exists: () => true,
    resolveCode: () => ({ command: 'code', prefix: [], env: {} }),
    run: (...args) => { calls.push(args); return { status: 0 }; },
  });
  assert.equal(calls.length, 2);
  for (let index = 0; index < calls.length; index++) {
    assert.equal(calls[index][0], 'code');
    assert.deepEqual(calls[index][1], ['--install-extension', extensions[index].vsix, '--profile', profile]);
    assert.equal(calls[index][2].shell, false);
  }
});

test('invalid profile and unknown option combinations never execute commands', () => {
  for (const args of [
    ['codex-usage-status', '--profile'], ['codex-usage-status', '--profile', ''],
    ['codex-usage-status', '--profile', '--install-extension'],
    ['codex-usage-status', '--profile', 'one', '--profile', 'two'],
  ]) assert.throws(() => parseSelection(args), /profile/);
});

test('a CLI failure stops later installations and reports the actual result', () => {
  for (const result of [{ status: 2 }, { status: null }, { error: new Error('CLI missing') }]) {
    let calls = 0;
    assert.throws(() => install(['codex-usage-status', 'codex-chat-pins'], {
      exists: () => true, resolveCode: () => ({ command: 'code', prefix: [] }),
      run: () => { calls++; return result; },
    }), /exit 2|unknown|CLI missing/);
    assert.equal(calls, 1);
  }
});

test('Windows resolves code.cmd to native Code.exe and CLI JS without executing a command shell', () => {
  const location = 'C:\\Users\\Some Name & Co\\Microsoft VS Code';
  const files = new Set([
    path.win32.join(location, 'bin', 'code.cmd'), path.win32.join(location, 'Code.exe'),
    path.win32.join(location, 'resources', 'app', 'out', 'cli.js'),
  ]);
  const env = { Path: `C:\\unrelated;"${location}\\bin"` };
  const resolved = codeCommand({ platform: 'win32', env, exists: file => files.has(file) });
  assert.equal(resolved.command, path.win32.join(location, 'Code.exe'));
  assert.deepEqual(resolved.prefix, [path.win32.join(location, 'resources/app/out/cli.js')]);
  assert.equal(resolved.env.ELECTRON_RUN_AS_NODE, '1');
  const calls = [];
  install(['vm-shutdown-client', '--profile', 'Music & Work'], {
    exists: () => true, resolveCode: () => resolved,
    run: (...args) => { calls.push(args); return { status: 0 }; },
  });
  assert.equal(calls[0][0], resolved.command);
  assert.deepEqual(calls[0][1], [...resolved.prefix, '--install-extension', extensions[3].vsix, '--profile', 'Music & Work']);
  assert.equal(calls[0][2].shell, false);
});

test('Windows rejects missing native CLI files instead of falling back to shell execution', () => {
  assert.throws(() => codeCommand({ platform: 'win32', env: { PATH: 'relative;C:\\fake\\bin' }, exists: file => file.endsWith('code.cmd') }), /not found/);
  for (const platform of ['darwin', 'linux']) {
    assert.equal(codeCommand({ platform }).command, 'code');
  }
});
