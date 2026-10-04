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
  let buffer = "";
  const received = [];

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
        } else if (message.method === "account/rateLimits/read") {
          child.stdout.write(`${JSON.stringify({
            id: message.id,
            result: { rateLimits: { limitId: "codex", primary: { usedPercent: 25 } } },
          })}\n`);
        }
      }
      callback();
    },
  });
  child.kill = () => child.emit("exit", 0, null);
  return { child, received };
}

test("initializes App Server before reading rate limits", async () => {
  const server = fakeAppServer();
  const client = new AppServerClient({
    executable: "/fake/codex",
    spawnProcess: () => server.child,
    requestTimeoutMs: 500,
  });

  await client.start();
  const response = await client.request("account/rateLimits/read");

  assert.equal(response.rateLimits.primary.usedPercent, 25);
  assert.deepEqual(server.received.map((message) => message.method), [
    "initialize",
    "initialized",
    "account/rateLimits/read",
  ]);
  client.stop();
});

test("forwards App Server notifications", async () => {
  const server = fakeAppServer();
  const client = new AppServerClient({ executable: "/fake/codex", spawnProcess: () => server.child });
  await client.start();

  const notification = new Promise((resolve) => client.once("notification", resolve));
  server.child.stdout.write(`${JSON.stringify({
    method: "account/rateLimits/updated",
    params: { rateLimits: { limitId: "codex", primary: { usedPercent: 31 } } },
  })}\n`);

  assert.equal((await notification).params.rateLimits.primary.usedPercent, 31);
  client.stop();
});

test("controls malformed messages, request errors, timeouts, and process exits", async () => {
  const logs = [];
  const server = fakeAppServer();
  const client = new AppServerClient({
    executable: "/fake/codex",
    spawnProcess: () => server.child,
    logger: message => logs.push(message),
    requestTimeoutMs: 10,
  });
  await client.start();
  await client.start();

  server.child.stderr.write("diagnostic\n");
  client.handleLine("not-json");
  client.handleLine('{"id":999,"result":{}}');
  assert.equal(logs.some(message => /non-JSON/.test(message)), true);
  assert.equal(logs.some(message => /diagnostic/.test(message)), true);

  const failed = client.request("failure");
  const failedId = client.nextRequestId - 1;
  client.handleLine(JSON.stringify({ id: failedId, error: { message: "denied" } }));
  await assert.rejects(failed, /denied/);
  await assert.rejects(client.request("timeout"), /timed out/);

  const exited = new Promise(resolve => client.once("exit", resolve));
  server.child.emit("exit", 9, null);
  assert.match((await exited).message, /code 9/);
  await assert.rejects(client.request("after-exit"), /not running/);
  assert.throws(() => client.notify("after-exit"), /not running/);
  client.stop();
});

test("rejects startup and pending requests when the child process fails", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  child.kill = () => {};
  const client = new AppServerClient({ executable: "/fake/codex", spawnProcess: () => child, requestTimeoutMs: 20 });
  const started = client.start();
  child.emit("error", new Error("spawn failed"));
  await assert.rejects(started, /spawn failed|stopped/);
  assert.equal(client.process, null);
});
