"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { ShutdownAlarm, dingCountAt } = require("../src/alarm");

class EventEmitter {
  constructor() {
    this.listeners = new Set();
    this.event = listener => {
      this.listeners.add(listener);
      return { dispose: () => this.listeners.delete(listener) };
    };
  }
  fire(value) {
    for (const listener of this.listeners) listener(value);
  }
  dispose() {
    this.listeners.clear();
  }
}

test("alarm schedule uses milestone, five-second, and one-second dings", () => {
  assert.equal(dingCountAt(900), 2);
  assert.equal(dingCountAt(300), 2);
  assert.equal(dingCountAt(60), 2);
  assert.equal(dingCountAt(30), 1);
  assert.equal(dingCountAt(25), 1);
  assert.equal(dingCountAt(11), 0);
  assert.equal(dingCountAt(10), 1);
  assert.equal(dingCountAt(1), 1);
  assert.equal(dingCountAt(0), 0);
});

test("alarm emits hidden terminal bells and a visual flash for every ding", async () => {
  const writes = [];
  let flashes = 0;
  let terminalOptions;
  const terminal = { dispose() {} };
  const vscode = {
    EventEmitter,
    window: {
      createTerminal(options) {
        terminalOptions = options;
        options.pty.onDidWrite(value => writes.push(value));
        return terminal;
      },
    },
  };
  const alarm = new ShutdownAlarm({
    vscode,
    presenter: { flashAlarm() { flashes += 1; } },
    output: { appendLine() {} },
    delay: async () => {},
  });
  alarm.start();

  assert.equal(terminalOptions.hideFromUser, true);
  assert.equal(alarm.ownsTerminal(terminal), true);
  await alarm.updateCountdown("fixed:1", 901_000);
  assert.equal(writes.length, 0);
  await alarm.updateCountdown("fixed:1", 900_000);
  assert.equal(writes.length, 2);
  await alarm.updateCountdown("fixed:1", 899_000);
  assert.equal(writes.length, 2);
  alarm.clearCountdown();
  await alarm.updateCountdown("grace:1", 30_000, { announceCurrent: true });
  assert.equal(writes.length, 3);
  await alarm.updateCountdown("grace:1", 25_000);
  assert.equal(writes.length, 4);
  await alarm.playFinal();
  assert.equal(writes.length, 7);
  assert.equal(flashes, 7);
  assert(writes.every(value => value === "\x07"));
  alarm.dispose();
});
