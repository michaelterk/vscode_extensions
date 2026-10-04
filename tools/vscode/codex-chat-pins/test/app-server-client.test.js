"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough, Writable } = require("node:stream");
const test = require("node:test");
const { AppServerClient } = require("../src/app-server-client");

function fakeAppServer() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  const received = [];
  let buffer = "";
  child.stdin = new Writable({
    write(chunk, _encoding, callback) {
      buffer += chunk.toString();
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const message = JSON.parse(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        received.push(message);
        if (message.method === "initialize") {
          child.stdout.write(`${JSON.stringify({ id: message.id, result: { userAgent: "fake" } })}\n`);
        } else if (message.method === "thread/list") {
          child.stdout.write(`${JSON.stringify({ id: message.id, result: { data: [] } })}\n`);
        }
      }
      callback();
    },
  });
  child.kill = () => child.emit("exit", 0, null);
  return { child, received };
}

test("initializes before making thread requests", async () => {
  const server = fakeAppServer();
  const client = new AppServerClient({
    executable: "/fake/codex",
    spawnProcess: () => server.child,
    requestTimeoutMs: 500,
  });
  await client.start();
  await client.start();
  assert.deepEqual(await client.request("thread/list", {}), { data: [] });
  assert.deepEqual(server.received.map(message => message.method), [
    "initialize",
    "initialized",
    "thread/list",
  ]);
  client.stop();
});

test("forwards notifications and hides App Server diagnostics", async () => {
  const logs = [];
  const server = fakeAppServer();
  const client = new AppServerClient({
    executable: "/fake/codex",
    spawnProcess: () => server.child,
    logger: message => logs.push(message),
  });
  await client.start();
  const notification = new Promise(resolve => client.once("notification", resolve));
  server.child.stdout.write(`${JSON.stringify({ method: "thread/name/updated", params: {} })}\n`);
  server.child.stderr.write("private diagnostic\n");
  client.handleLine("not-json");
  client.handleLine('{"id":999,"result":{}}');
  assert.equal((await notification).method, "thread/name/updated");
  assert.equal(logs.includes("Codex App Server wrote a diagnostic message."), true);
  assert.equal(logs.includes("Ignored a non-JSON App Server message."), true);
  assert.equal(logs.some(message => message.includes("private diagnostic")), false);
  client.stop();
});

test("handles request errors, timeouts, and exits", async () => {
  const server = fakeAppServer();
  const client = new AppServerClient({
    executable: "/fake/codex",
    spawnProcess: () => server.child,
    requestTimeoutMs: 10,
  });
  await client.start();
  const failed = client.request("failure");
  client.handleLine(JSON.stringify({ id: client.nextRequestId - 1, error: { message: "denied" } }));
  await assert.rejects(failed, /denied/);
  await assert.rejects(client.request("timeout"), /timed out/);
  const exited = new Promise(resolve => client.once("exit", resolve));
  server.child.emit("exit", 9, null);
  assert.match((await exited).message, /code 9/);
  await assert.rejects(client.request("after-exit"), /not running/);
  assert.throws(() => client.notify("after-exit"), /not running/);
  client.stop();
});

test("rejects startup when spawning fails", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  child.kill = () => {};
  const client = new AppServerClient({
    executable: "/fake/codex",
    spawnProcess: () => child,
    requestTimeoutMs: 20,
  });
  const started = client.start();
  child.emit("error", new Error("spawn failed"));
  await assert.rejects(started, /spawn failed|stopped/);
  assert.equal(client.process, null);
});

test("reports signaled process exits", async () => {
  const server = fakeAppServer();
  const client = new AppServerClient({ executable: "/fake/codex", spawnProcess: () => server.child });
  await client.start();
  const exited = new Promise(resolve => client.once("exit", resolve));
  server.child.emit("exit", null, "SIGTERM");
  assert.match((await exited).message, /signal SIGTERM/);
});
