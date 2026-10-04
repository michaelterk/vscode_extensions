"use strict";

const fs = require("node:fs");
const path = require("node:path");

const INTENT_FILE = "shutdown-intent.json";

function readIntentStateSync(directory) {
  try {
    const record = JSON.parse(fs.readFileSync(path.join(directory, INTENT_FILE), "utf8"));
    const valid = typeof record?.id === "string"
      && record.id
      && Number.isInteger(record.ownerPid)
      && record.ownerPid > 0;
    return { present: true, record: valid ? record : null };
  } catch (error) {
    return { present: error?.code !== "ENOENT", record: null };
  }
}

function intentMatchesSync(directory, intentId, ownerPid = process.pid) {
  const state = readIntentStateSync(directory);
  return Boolean(
    state.present
    && state.record
    && state.record.id === intentId
    && state.record.ownerPid === ownerPid,
  );
}

function currentIntentId(directory) {
  return readIntentStateSync(directory).record?.id || null;
}

function inhibitorPrefix(intentId) {
  return `shutdown-inhibit-${intentId}-`;
}

function hasInhibitorSync(directory, intentId) {
  try {
    return fs.readdirSync(directory).some((name) => name.startsWith(inhibitorPrefix(intentId)));
  } catch {
    return true;
  }
}

function publishInhibitorSync(directory, reason) {
  const intent = readIntentStateSync(directory).record;
  if (!intent) return false;
  const filePath = path.join(directory, `${inhibitorPrefix(intent.id)}${process.pid}.json`);
  try {
    fs.writeFileSync(filePath, `${JSON.stringify({
      intentId: intent.id,
      pid: process.pid,
      reason,
      createdAt: Date.now(),
    })}\n`, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
  }
  return true;
}

module.exports = {
  INTENT_FILE,
  currentIntentId,
  hasInhibitorSync,
  inhibitorPrefix,
  intentMatchesSync,
  publishInhibitorSync,
  readIntentStateSync,
};
