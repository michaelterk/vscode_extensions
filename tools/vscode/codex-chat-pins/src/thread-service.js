"use strict";

const PINNED_THREAD_SECTION_ID = "01984de2-8f74-7c91-a3b2-5c5e937cf318";

class ThreadService {
  constructor(client) {
    this.client = client;
  }

  async listThreads({ isPinned }) {
    const threads = [];
    let cursor = null;
    let pageCount = 0;

    do {
      const result = await this.client.request("thread/list", {
        cursor,
        limit: 100,
        sortKey: "updated_at",
        sortDirection: "desc",
        sourceKinds: ["vscode", "cli"],
        sectionId: isPinned ? PINNED_THREAD_SECTION_ID : null,
      });
      if (!Array.isArray(result?.data)) {
        throw new Error("Codex App Server returned an invalid thread list.");
      }
      threads.push(...result.data.filter(thread => thread && typeof thread.id === "string"));
      cursor = typeof result.nextCursor === "string" && result.nextCursor ? result.nextCursor : null;
      pageCount += 1;
    } while (cursor && pageCount < 50);

    return threads;
  }

  async setPinned(threadId, isPinned) {
    if (typeof threadId !== "string" || !threadId) throw new Error("A Codex thread ID is required.");
    await this.client.request("thread/section/move", {
      threadId,
      sectionId: isPinned ? PINNED_THREAD_SECTION_ID : null,
      beforeThreadId: null,
    });
    const result = await this.client.request("thread/read", { threadId, includeTurns: false });
    const isConfirmedPinned = result?.thread?.section?.id === PINNED_THREAD_SECTION_ID;
    if (isConfirmedPinned !== isPinned) {
      throw new Error("Codex did not confirm the updated pin state.");
    }
    return result.thread;
  }
}

module.exports = { PINNED_THREAD_SECTION_ID, ThreadService };
