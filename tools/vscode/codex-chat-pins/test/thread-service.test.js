"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { PINNED_THREAD_SECTION_ID, ThreadService } = require("../src/thread-service");

test("lists valid threads across pages with interactive source filters", async () => {
  const calls = [];
  const client = {
    async request(method, params) {
      calls.push({ method, params });
      if (!params.cursor) return { data: [{ id: "one" }, null, {}], nextCursor: "next" };
      return { data: [{ id: "two" }], nextCursor: null };
    },
  };
  const threads = await new ThreadService(client).listThreads({ isPinned: true });
  assert.deepEqual(threads.map(thread => thread.id), ["one", "two"]);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].params.sourceKinds, ["vscode", "cli"]);
  assert.equal(calls[0].params.sectionId, PINNED_THREAD_SECTION_ID);
  assert.equal(calls[1].params.cursor, "next");
});

test("lists unpinned threads using the unsectioned filter", async () => {
  const calls = [];
  const service = new ThreadService({
    async request(method, params) {
      calls.push({ method, params });
      return { data: [], nextCursor: null };
    },
  });
  await service.listThreads({ isPinned: false });
  assert.equal(calls[0].params.sectionId, null);
});

test("rejects invalid list and pin responses", async () => {
  const invalidList = new ThreadService({ request: async () => ({ data: null }) });
  await assert.rejects(invalidList.listThreads({ isPinned: false }), /invalid thread list/);

  const invalidPin = new ThreadService({
    request: async method => method === "thread/read" ? { thread: { section: null } } : {},
  });
  await assert.rejects(invalidPin.setPinned("thread", true), /did not confirm/);
  await assert.rejects(invalidPin.setPinned("", true), /thread ID/);
});

test("moves chats into and out of the built-in pinned section", async () => {
  const calls = [];
  let pinned = true;
  const service = new ThreadService({
    async request(method, params) {
      calls.push({ method, params });
      if (method === "thread/section/move") {
        pinned = params.sectionId === PINNED_THREAD_SECTION_ID;
        return {};
      }
      return {
        thread: {
          id: params.threadId,
          section: pinned ? { id: PINNED_THREAD_SECTION_ID, name: "Pinned" } : null,
        },
      };
    },
  });
  assert.equal((await service.setPinned("thread-1", true)).section.id, PINNED_THREAD_SECTION_ID);
  assert.equal((await service.setPinned("thread-1", false)).section, null);
  assert.deepEqual(calls[0], {
    method: "thread/section/move",
    params: { threadId: "thread-1", sectionId: PINNED_THREAD_SECTION_ID, beforeThreadId: null },
  });
  assert.deepEqual(calls[1], {
    method: "thread/read",
    params: { threadId: "thread-1", includeTurns: false },
  });
});
