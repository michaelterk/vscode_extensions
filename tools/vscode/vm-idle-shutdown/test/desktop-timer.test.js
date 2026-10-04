"use strict";

const assert = require("node:assert/strict");
const Module = require("node:module");
const test = require("node:test");
const { DesktopTimer } = require("../src/desktop-timer");

function fixture(context, { saved = null, now = 1_000, minutes = 60 } = {}) {
  context.mock.timers.enable({ apis: ["setInterval"] });
  const state = { value: saved, now, fail: false, choice: null };
  const alerts = [];
  const displays = [];
  const menus = [];
  const reads = [];
  const workspaceState = {
    get: () => state.value,
    async update(_key, value) { if (state.fail) throw new Error("Storage unavailable"); state.value = value; },
  };
  const vscode = {
    ThemeColor: class { constructor(id) { this.id = id; } },
    workspace: { getConfiguration: () => ({ get(key) { reads.push(key); return minutes; } }) },
    window: {
      showInformationMessage: async message => alerts.push(message),
      showQuickPick: async (items, options) => { menus.push({ items, options }); return state.choice; },
    },
  };
  const presenter = { setState: (...args) => displays.push(args) };
  const alarm = { start() {}, clearCountdown() {}, updateCountdown() {}, async playFinal() {} };
  const create = () => new DesktopTimer({ vscode, context: { workspaceState }, presenter, alarm, now: () => state.now });
  const timer = create();
  context.after(() => timer.dispose());
  return { timer, create, state, alerts, displays, menus, reads };
}

test("desktop timers start off, use bounded countdown settings, and persist independently of shutdown settings", async context => {
  const f = fixture(context, { minutes: 999 });
  await f.timer.start();
  assert.equal(f.state.value, null);
  assert.equal(f.displays.at(-1)[0], "$(clock) Timer off");
  await f.timer.startCountdown();
  assert.equal(f.state.value.deadline, 1_000 + 120 * 60_000);
  assert.deepEqual(f.reads, ["countdownMinutes"]);
  await f.timer.extend(15);
  assert.equal(f.state.value.deadline, 1_000 + 135 * 60_000);
  assert.equal(f.displays.at(-1)[0], "$(clock) Timer 135:00");
  await f.timer.stop();
  assert.equal(f.state.value, null);
  assert.equal(f.create().record, null);
});

test("expiry is notified once despite overlapping ticks and reloads; unnotified expired deadlines notify on reopening", async context => {
  const f = fixture(context, { saved: { deadline: 2_000, notified: false } });
  await f.timer.start();
  assert.equal(f.displays.at(-1)[0], "$(clock) Timer 00:01");
  f.state.now = 3_000;
  await Promise.all([f.timer.tick(), f.timer.tick(), f.timer.tick()]);
  assert.deepEqual(f.alerts, ["Your timer reached zero."]);
  assert.equal(f.state.value.notified, true);
  assert.equal(f.displays.at(-1)[0], "$(bell) Timer 00:00");
  f.timer.dispose();
  const reloaded = f.create();
  await reloaded.start();
  await reloaded.tick();
  reloaded.dispose();
  assert.equal(f.alerts.length, 1);
  f.state.value = { deadline: 2_000, notified: false };
  const reopened = f.create();
  await reopened.start();
  reopened.dispose();
  assert.equal(f.alerts.length, 2);
});

test("desktop menu starts, extends, shortens and stops reminders without shutdown or LIMIT controls", async context => {
  const f = fixture(context);
  for (const choice of [null, { action: "start" }, { action: "extend", minutes: 30 }, { action: "minute" }, { action: "stop" }]) {
    f.state.choice = choice;
    await f.timer.showMenu();
    if (choice?.action === "minute") assert.equal(f.state.value.deadline, f.state.now + 60_000);
  }
  assert.equal(f.state.value, null);
  assert(f.menus.every(menu => menu.options.title === "Reminder Timer"));
  assert.doesNotMatch(JSON.stringify(f.menus), /shutdown|power.off|LIMIT/i);
  assert(f.menus[0].items.some(item => item.label === "Start timer (60 minutes)"));
  assert(f.menus[2].items.some(item => item.label === "Start over (60 minutes)"));
});

test("failed persistence prevents duplicate expiry alerts, and invalid saved state stays stopped", async context => {
  const f = fixture(context, { saved: { deadline: "invalid", notified: true }, minutes: NaN });
  assert.equal(f.timer.record, null);
  await f.timer.startCountdown();
  assert.equal(f.state.value.deadline, f.state.now + 60 * 60_000);
  f.state.now += 60 * 60_000;
  f.state.fail = true;
  await assert.rejects(f.timer.tick(), /Storage unavailable/);
  assert.equal(f.alerts.length, 0);
  assert.equal(f.state.value.notified, false);
  f.state.fail = false;
  await f.timer.tick();
  await f.timer.tick();
  assert.equal(f.alerts.length, 1);
  f.timer.dispose();
  await f.timer.startCountdown();
  assert.equal(f.state.value.notified, true);
});

for (const platform of ["darwin", "win32"]) {
  for (const mode of ["immediate", "graceful"]) {
    test(`${platform} activation ignores saved ${mode} shutdown configuration and never loads destructive dependencies`, async context => {
      context.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: 1_000 });
      const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
      Object.defineProperty(process, "platform", { ...descriptor, value: platform });
      const registered = new Map();
      const calls = [];
      const notices = [];
      const item = { show() {}, dispose() {} };
      const state = { value: null, fail: false };
      const dispose = { dispose() {} };
      const vscode = {
        StatusBarAlignment: { Right: 2 },
        ThemeColor: class { constructor(id) { this.id = id; } },
        EventEmitter: class { event() {} fire() {} dispose() {} },
        commands: {
          registerCommand(name, callback) { registered.set(name, callback); return dispose; },
          executeCommand: async (...args) => calls.push(args),
        },
        window: {
          createOutputChannel: () => ({ appendLine() {}, dispose() {} }),
          createStatusBarItem: () => item,
          createTerminal: () => dispose,
          showInformationMessage: async message => notices.push(message),
          showErrorMessage: async message => notices.push(message),
          showQuickPick: async () => undefined,
        },
        workspace: { getConfiguration: () => ({
          get: (key, fallback) => ({ enabled: true, shutdownMode: mode, shutdownCommand: ["forbidden-shutdown"], countdownMinutes: 60 })[key] ?? fallback,
          update: () => { throw new Error("Desktop timer must not alter machine configuration"); },
        }) },
      };
      const extensionContext = {
        subscriptions: [],
        workspaceState: {
          get: () => state.value,
          async update(_key, value) { if (state.fail) throw new Error("Storage failed"); state.value = value; },
        },
      };
      const extensionPath = require.resolve("../src/extension");
      const previous = require.cache[extensionPath];
      const originalLoad = Module._load;
      Module._load = function(request, parent, isMain) {
        if (request === "vscode") return vscode;
        if (/activity-store|codex-setup|controller|gce-limit|human-activity|reconnect-guard|shutdown-command|shutdown-sequence|process-inspector|coordinator-path/.test(request)) {
          throw new Error(`Desktop loaded forbidden dependency: ${request}`);
        }
        return originalLoad.call(this, request, parent, isMain);
      };
      context.after(() => {
        extensionContext.subscriptions.forEach(subscription => subscription.dispose());
        Module._load = originalLoad;
        Object.defineProperty(process, "platform", descriptor);
        if (previous) require.cache[extensionPath] = previous;
        else delete require.cache[extensionPath];
      });
      delete require.cache[extensionPath];
      require("../src/extension").activate(extensionContext);
      const timer = extensionContext.subscriptions.find(subscription => subscription instanceof DesktopTimer);
      await timer.pending;
      assert.equal(state.value, null, "saved automatic shutdown settings cannot start the desktop timer");
      assert.equal(item.text, "$(clock) Timer off");
      assert.deepEqual(calls, [["setContext", "vmIdleShutdown.reminderOnly", true]]);
      for (const name of ["runSafetyCheck", "setupCodexGuard", "restoreCodexConfiguration", "showStatus", "showReminderStatus", "showTimerMenu"]) {
        await registered.get(`vmIdleShutdown.${name}`)();
      }
      for (const name of ["enable", "disable", "resetCountdown", "stopReminder", "startReminder"]) {
        await registered.get(`vmIdleShutdown.${name}`)();
      }
      assert.equal(item.text, "$(clock) Timer 60:00");
      context.mock.timers.setTime(state.value.deadline);
      await timer.tick();
      await timer.tick();
      assert.equal(notices.filter(message => message === "Your timer reached zero.").length, 1);
      assert.doesNotMatch(item.text + item.tooltip, /VM off|shutdown|LIMIT/i);
      assert.equal(calls.length, 1, "no companion or provider commands were invoked");
      state.fail = true;
      await registered.get("vmIdleShutdown.startReminder")();
      assert(notices.some(message => message.includes("Storage failed")));
    });
  }
}

test("command palette separates reminder controls from Linux shutdown controls by extension-host context", () => {
  const manifest = require("../package.json");
  const palette = manifest.contributes.menus.commandPalette;
  for (const command of manifest.contributes.commands) {
    const entry = palette.find(item => item.command === command.command);
    const desktop = /Reminder/.test(command.command);
    assert.equal(entry.when, desktop ? "vmIdleShutdown.reminderOnly" : "!vmIdleShutdown.reminderOnly");
    if (desktop) assert.doesNotMatch(command.title, /shutdown/i);
  }
});
