"use strict";

const { AppServerClient } = require("../src/app-server-client");
const { findOnPath } = require("../src/codex-path");
const { ThreadService } = require("../src/thread-service");

async function main() {
  const executable = process.env.CODEX_CHAT_PINS_CODEX_PATH || await findOnPath("codex");
  if (!executable) throw new Error("Codex CLI was not found on PATH.");
  const client = new AppServerClient({ executable });
  try {
    await client.start();
    const service = new ThreadService(client);
    const pinned = await service.listThreads({ isPinned: true });
    const unpinned = await service.listThreads({ isPinned: false });
    const mismatches = [
      ...pinned.filter(thread => thread.section?.id !== "01984de2-8f74-7c91-a3b2-5c5e937cf318"),
      ...unpinned.filter(thread => thread.section != null),
    ];
    if (mismatches.length) {
      throw new Error("Codex App Server did not honor the requested pinned-section filter.");
    }
    process.stdout.write(
      `Read-only probe succeeded; found ${pinned.length} pinned and ${unpinned.length} unpinned Codex chat(s).\n`,
    );
  } finally {
    client.stop();
  }
}

main().catch(error => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
