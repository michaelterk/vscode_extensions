"use strict";

const { AppServerClient } = require("../src/app-server-client");
const { findOnPath } = require("../src/codex-path");
const { statusText } = require("../src/rate-limits");

async function main() {
  const configured = process.env.CODEX_STATUS_CODEX_PATH || "codex";
  const executable = await findOnPath(configured);
  if (!executable) {
    throw new Error("Codex CLI not found. Set CODEX_STATUS_CODEX_PATH to run this probe.");
  }

  const client = new AppServerClient({ executable, logger: console.error });
  try {
    await client.start();
    const result = await client.request("account/rateLimits/read");
    console.log(statusText(result));
  } finally {
    client.stop();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
