"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { HumanActivityMonitor } = require("../src/human-activity");

function event() {
  const listeners = new Set();
  const subscribe = (listener) => {
    listeners.add(listener);
    return { dispose: () => listeners.delete(listener) };
  };
  subscribe.fire = (value) => {
    for (const listener of listeners) {
      listener(value);
    }
  };
  return subscribe;
}

test("records VS Code interaction and active terminal executions", () => {
  const windowState = event();
  const selection = event();
  const terminalStart = event();
  const terminalEnd = event();
  const terminalOpen = event();
  const terminalClose = event();
  const taskStart = event();
  const taskEnd = event();
  const debugStart = event();
  const debugEnd = event();
  let time = 100;
  let activityCount = 0;
  const vscode = {
    window: {
      state: { active: false, focused: true },
      terminals: [],
      onDidChangeWindowState: windowState,
      onDidChangeTextEditorSelection: selection,
      onDidStartTerminalShellExecution: terminalStart,
      onDidEndTerminalShellExecution: terminalEnd,
      onDidOpenTerminal: terminalOpen,
      onDidCloseTerminal: terminalClose,
    },
    workspace: { workspaceFolders: [] },
    tasks: {
      taskExecutions: [],
      onDidStartTask: taskStart,
      onDidEndTask: taskEnd,
    },
    debug: {
      onDidStartDebugSession: debugStart,
      onDidTerminateDebugSession: debugEnd,
    },
  };
  const monitor = new HumanActivityMonitor({
    vscode,
    now: () => time,
    onActivity: () => { activityCount += 1; },
  });
  monitor.start();

  time = 200;
  selection.fire({});
  assert.equal(monitor.snapshot().lastHumanActivityAt, 200);
  terminalStart.fire({ execution: "command-1" });
  assert.equal(monitor.snapshot().terminalExecutionCount, 1);
  terminalEnd.fire({ execution: "command-1" });
  assert.equal(monitor.snapshot().terminalExecutionCount, 0);
  windowState.fire({ active: true, focused: true });
  assert.equal(monitor.snapshot().active, true);
  const terminal = { processId: Promise.resolve(123) };
  terminalOpen.fire(terminal);
  return Promise.resolve().then(() => {
    assert.deepEqual(monitor.snapshot().terminalProcessIds, [123]);
    taskStart.fire({ execution: "task-1" });
    debugStart.fire("debug-1");
    assert.equal(monitor.snapshot().taskExecutionCount, 1);
    assert.equal(monitor.snapshot().debugSessionCount, 1);
    taskEnd.fire({ execution: "task-1" });
    debugEnd.fire("debug-1");
    terminalClose.fire(terminal);
    assert.deepEqual(monitor.snapshot().terminalProcessIds, []);
    assert.equal(activityCount, 11);
    assert.equal(monitor.snapshot().activitySequence, 11);
    monitor.dispose();
  });
});

test("marks missing WindowState.active support as unsafe", () => {
  const windowState = event();
  const monitor = new HumanActivityMonitor({
    vscode: {
      window: { state: { focused: true }, onDidChangeWindowState: windowState },
      workspace: { workspaceFolders: [] },
    },
  });
  assert.equal(monitor.snapshot().activitySupported, false);
  assert.equal(monitor.snapshot().active, null);
});

test("ignores the extension's hidden alarm terminal", async () => {
  const terminalOpen = event();
  const alarmTerminal = { processId: Promise.resolve(undefined) };
  const userTerminal = { processId: Promise.resolve(456) };
  const monitor = new HumanActivityMonitor({
    vscode: {
      window: {
        state: { active: false },
        terminals: [alarmTerminal],
        onDidOpenTerminal: terminalOpen,
      },
      workspace: { workspaceFolders: [] },
    },
    shouldTrackTerminal: terminal => terminal !== alarmTerminal,
  });
  monitor.start();
  terminalOpen.fire(alarmTerminal);
  terminalOpen.fire(userTerminal);
  await Promise.resolve();

  assert.deepEqual(monitor.snapshot().terminalProcessIds, [456]);
  assert.equal(monitor.snapshot().terminalProcessErrorCount, 0);
  monitor.dispose();
});
