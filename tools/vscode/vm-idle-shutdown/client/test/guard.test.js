"use strict";

const assert = require("node:assert/strict");
const Module = require("node:module");
const test = require("node:test");
const { ClientGuard, validateRemoteWorkspace } = require("../src/guard");

function fixture() {
  const calls = [];
  const vscode = {
    env: { remoteName: "ssh-remote" },
    workspace: { workspaceFolders: [{ uri: { scheme: "vscode-remote", authority: "ssh-remote+dev-vm" } }] },
    commands: { executeCommand: async command => calls.push(command) },
  };
  return { guard: new ClientGuard({ vscode }), vscode, calls };
}

test("activation, missed heartbeats, LIMIT, shutdown, and restarts never control the window or connection", t => {
  t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: 1_000 });
  const { vscode, calls } = fixture();
  const windows = [];
  const extensionPath = require.resolve("../src/extension");
  const previous = require.cache[extensionPath];
  const originalLoad = Module._load;
  Module._load = function(request, parent, isMain) {
    if (request === "vscode") return vscode;
    return originalLoad.call(this, request, parent, isMain);
  };
  t.after(() => {
    Module._load = originalLoad;
    if (previous) require.cache[extensionPath] = previous;
    else delete require.cache[extensionPath];
  });
  delete require.cache[extensionPath];
  const { activate } = require("../src/extension");
  const openWindow = () => {
    const registered = new Map();
    const context = { subscriptions: [] };
    vscode.commands.registerCommand = (name, callback) => {
      registered.set(name, callback);
      return { dispose: () => registered.delete(name) };
    };
    activate(context);
    assert.equal(registered.size, 4);
    const window = {
      invoke: (method, ...args) => registered.get(`vmShutdownClient.${method}`)(...args),
      dispose: () => context.subscriptions.forEach(item => item.dispose()),
    };
    windows.push(window);
    return window;
  };
  const first = openWindow();
  assert.equal(first.invoke("heartbeat"), true);
  assert.equal(first.invoke("setLimit", 31_000), true);
  for (const elapsed of [20_000, 2_000, 8_000, 60_000]) {
    t.mock.timers.tick(elapsed);
    assert.deepEqual(calls, []);
  }
  assert.equal(first.invoke("arm"), true);
  t.mock.timers.tick(2_000);
  const second = openWindow();
  assert.equal(second.invoke("cancel"), true);
  first.dispose();
  const restarted = openWindow();
  assert.equal(restarted.invoke("setLimit", 31_000), true);
  assert.equal(restarted.invoke("arm"), true);
  t.mock.timers.tick(86_400_000);
  for (const window of windows) window.dispose();
  t.mock.timers.tick(86_400_000);
  assert.deepEqual(calls, []);
});

test("runtime limit validation retains the command contract", () => {
  const { guard } = fixture();
  for (const deadline of [undefined, null, "31000", NaN, Infinity, -1, 0]) {
    assert.throws(() => guard.setLimit(deadline), /Invalid VM runtime limit/);
  }
  assert.equal(guard.setLimit(31_000), true);
});

test("supported, encoded, and other SSH hosts retain their acknowledgements", () => {
  const { guard, vscode } = fixture();
  for (const host of ["dev-vm", Buffer.from(JSON.stringify({ hostName: "dev-vm" })).toString("hex")]) {
    vscode.workspace.workspaceFolders[0].uri.authority = `ssh-remote+${host}`;
    assert.doesNotThrow(() => validateRemoteWorkspace(vscode));
    assert.equal(guard.arm(), true);
    assert.equal(guard.cancel(), true);
  }
  for (const host of ["another-vm", "cafe", "deadbeef"]) {
    vscode.workspace.workspaceFolders[0].uri.authority = `ssh-remote+${host}`;
    assert.doesNotThrow(() => validateRemoteWorkspace(vscode));
    assert.equal(guard.arm(), true);
  }
  vscode.env.remoteName = undefined;
  assert.doesNotThrow(() => validateRemoteWorkspace(vscode));
  assert.equal(guard.arm(), true);
});

test("local workspace files retain remote host validation", () => {
  const { guard, vscode } = fixture();
  for (const scheme of ["file", "untitled"]) {
    vscode.workspace.workspaceFile = { scheme, authority: "" };
    assert.doesNotThrow(() => validateRemoteWorkspace(vscode));
    assert.equal(guard.arm(), true);
  }
  vscode.workspace.workspaceFolders[0].uri.authority = "ssh-remote+";
  assert.throws(() => guard.arm(), /Cannot identify this SSH host/);
  vscode.workspace.workspaceFolders = [];
  assert.throws(() => guard.arm(), /Cannot identify this SSH host/);
  assert.throws(() => guard.cancel(), /Cannot identify this SSH host/);
  assert.throws(() => guard.setLimit(31_000), /Cannot identify this SSH host/);
  assert.equal(guard.heartbeat(), true);
});
