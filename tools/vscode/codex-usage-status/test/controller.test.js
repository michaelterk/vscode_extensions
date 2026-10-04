"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");
const { CodexStatusController } = require("../src/controller");

function fixture() {
  const events = [];
  const configuration = {
    get(name, fallback) {
      return name === "refreshIntervalSeconds" ? 30 : fallback;
    },
  };
  const vscode = {
    workspace: { getConfiguration: () => configuration },
    window: { async showErrorMessage(message) { events.push(["notification", message]); } },
  };
  const presenter = {
    showLoading: () => events.push(["loading"]),
    showUsage: result => events.push(["usage", result]),
    showError: error => events.push(["error", error.message]),
    recreate: () => events.push(["recreate"]),
  };
  const output = { appendLine: line => events.push(["output", line]) };
  return { vscode, presenter, output, controller: new CodexStatusController({ vscode, presenter, output }), events };
}

test("controller refreshes, merges notifications, restarts, and disposes", async () => {
  const { controller, events } = fixture();
  const result = { rateLimits: { limitId: "codex", primary: { usedPercent: 20 } } };
  let stopped = 0;
  controller.client = {
    async request(method) {
      assert.equal(method, "account/rateLimits/read");
      return result;
    },
    stop() { stopped += 1; },
  };

  await controller.performRefresh(false);
  assert.equal(controller.latestResult, result);
  assert.equal(events.some(([kind]) => kind === "usage"), true);

  controller.handleNotification({
    method: "account/rateLimits/updated",
    params: { rateLimits: { limitId: "codex", primary: { usedPercent: 35 } } },
  });
  assert.equal(controller.latestResult.rateLimits.primary.usedPercent, 35);

  let notificationRefreshes = 0;
  controller.refresh = async options => { notificationRefreshes += 1; assert.deepEqual(options, undefined); };
  controller.handleNotification({ method: "account/updated" });
  controller.handleNotification({ method: "unrelated" });
  assert.equal(notificationRefreshes, 1);

  controller.schedulePolling();
  controller.refresh = async options => { assert.deepEqual(options, { notifyOnError: true }); };
  await controller.restart();
  assert.equal(stopped, 1);
  assert.equal(controller.latestResult, null);
  assert.equal(events.some(([kind]) => kind === "recreate"), true);
  controller.dispose();
  assert.equal(controller.disposed, true);
  assert.equal(controller.pollTimer, null);
});

test("controller coalesces refreshes and reports controlled failures", async () => {
  const { controller, events } = fixture();
  let release;
  let refreshes = 0;
  controller.performRefresh = () => { refreshes += 1; return new Promise(resolve => { release = resolve; }); };
  const first = controller.refresh();
  const second = controller.refresh();
  assert.equal(refreshes, 1);
  release();
  await first;
  assert.equal(controller.refreshPromise, null);

  let stopped = 0;
  controller.client = {
    async request() { throw new Error("offline"); },
    stop() { stopped += 1; },
  };
  delete controller.performRefresh;
  await controller.performRefresh(true);
  assert.equal(stopped, 1);
  assert.equal(controller.client, null);
  assert.equal(events.some(([kind, message]) => kind === "error" && message === "offline"), true);
  assert.equal(events.some(([kind]) => kind === "notification"), true);
});

test("controller start shows loading and handles disposal during connection", async () => {
  const { controller, events } = fixture();
  controller.schedulePolling = () => events.push(["polling"]);
  controller.refresh = async () => events.push(["refresh"]);
  await controller.start();
  assert.deepEqual(events.slice(0, 3), [["loading"], ["polling"], ["refresh"]]);

  controller.client = { stop() {} };
  await controller.connect();
});

test("controller connects the App Server and handles notifications and exits", async () => {
  const { vscode, presenter, output, events } = fixture();
  class Client extends EventEmitter {
    constructor(options) { super(); this.options = options; Client.instance = this; }
    async start() { this.started = true; }
    stop() { this.stopped = true; }
  }
  const controller = new CodexStatusController({
    vscode,
    presenter,
    output,
    Client,
    resolveExecutable: async (_vscode, configured) => {
      assert.equal(configured, "");
      return "/fake/codex";
    },
  });
  await controller.connect();
  assert.equal(controller.client, Client.instance);
  assert.equal(Client.instance.started, true);
  Client.instance.options.logger("diagnostic");
  Client.instance.emit("notification", { method: "unrelated" });
  Client.instance.emit("exit", new Error("exited"));
  assert.equal(controller.client, null);
  assert.equal(events.some(([kind, message]) => kind === "error" && message === "exited"), true);

  const disposed = new CodexStatusController({
    vscode,
    presenter,
    output,
    Client,
    resolveExecutable: async () => "/fake/codex",
  });
  disposed.disposed = true;
  await disposed.connect();
  assert.equal(disposed.client, null);
  assert.equal(Client.instance.stopped, true);
});
