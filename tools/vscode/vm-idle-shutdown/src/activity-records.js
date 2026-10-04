"use strict";

const {
  ACTIVITY_STATE_VERSION,
  HEARTBEAT_STALE_MS,
  MAX_FUTURE_SKEW_MS,
} = require("./constants");

function processIdFromName(name) {
  const match = /^(?:window|proxy)-(\d+)\b/.exec(name);
  return match ? Number(match[1]) : null;
}

function isNonNegativeInteger(value) {
  return Number.isInteger(value) && value >= 0;
}

function isPositiveInteger(value) {
  return Number.isInteger(value) && value > 0;
}

function isValidTimestamp(value, now) {
  return Number.isInteger(value) && value >= 0 && value <= now + MAX_FUTURE_SKEW_MS;
}

function validateWindowRecord(record, name, now) {
  if (!record || typeof record !== "object" || Array.isArray(record)) return "not an object";
  if (record.version !== ACTIVITY_STATE_VERSION) return "unsupported version";
  if (!isPositiveInteger(record.pid) || record.pid !== processIdFromName(name)) return "invalid process id";
  if (!isValidTimestamp(record.heartbeatAt, now)) return "invalid heartbeat timestamp";
  if (!isValidTimestamp(record.lastHumanActivityAt, now)) return "invalid activity timestamp";
  if (!isNonNegativeInteger(record.activitySequence)) return "invalid activity sequence";
  if (record.shutdownIntentId !== null && typeof record.shutdownIntentId !== "string") {
    return "invalid shutdown intent acknowledgement";
  }
  if (typeof record.activitySupported !== "boolean") return "invalid activity support state";
  if (record.activitySupported ? typeof record.active !== "boolean" : record.active !== null) {
    return "invalid active state";
  }
  for (const field of [
    "terminalExecutionCount",
    "terminalProcessPendingCount",
    "terminalProcessErrorCount",
    "taskExecutionCount",
    "debugSessionCount",
  ]) {
    if (!isNonNegativeInteger(record[field])) return `invalid ${field}`;
  }
  if (!Array.isArray(record.terminalProcessIds) || !record.terminalProcessIds.every(isPositiveInteger)) {
    return "invalid terminal process ids";
  }
  return null;
}

function validateProxyRecord(record, name, now) {
  if (!record || typeof record !== "object" || Array.isArray(record)) return "not an object";
  if (record.version !== ACTIVITY_STATE_VERSION) return "unsupported version";
  if (!isPositiveInteger(record.proxyPid) || record.proxyPid !== processIdFromName(name)) {
    return "invalid relay process id";
  }
  if (!isPositiveInteger(record.codexPid)) return "invalid Codex process id";
  if (!isValidTimestamp(record.heartbeatAt, now)) return "invalid heartbeat timestamp";
  if (!isValidTimestamp(record.lastAgentActivityAt, now)) return "invalid activity timestamp";
  if (!isNonNegativeInteger(record.activitySequence)) return "invalid activity sequence";
  if (record.shutdownIntentId !== null && typeof record.shutdownIntentId !== "string") {
    return "invalid shutdown intent acknowledgement";
  }
  if (typeof record.instanceId !== "string" || !record.instanceId || record.instanceId.length > 200) {
    return "invalid relay instance id";
  }
  if (typeof record.running !== "boolean" || typeof record.ready !== "boolean") {
    return "invalid relay lifecycle state";
  }
  if (record.protocolFault !== null && typeof record.protocolFault !== "string") {
    return "invalid protocol fault state";
  }
  if (!isNonNegativeInteger(record.activeCount) || !isNonNegativeInteger(record.uncertainCount)) {
    return "invalid Codex activity counts";
  }
  return null;
}

function inspectWindowRecord({ record, name, now, processAlive, blockers, terminalRootPids }) {
  const validationError = validateWindowRecord(record, name, now);
  if (validationError) {
    if (processAlive(processIdFromName(name))) {
      blockers.push(`VS Code activity monitor ${name} is invalid (${validationError}).`);
    }
    return false;
  }
  const alive = processAlive(record.pid);
  if (now - record.heartbeatAt > HEARTBEAT_STALE_MS) {
    if (alive) blockers.push(`VS Code activity monitor ${name} has a stale heartbeat.`);
    return false;
  }
  if (!alive) blockers.push(`VS Code activity monitor ${name} cannot be verified.`);
  if (!record.activitySupported) blockers.push("This VS Code window cannot report reliable user activity.");
  if (record.active) blockers.push("A VS Code window has recent user input.");
  if (record.terminalExecutionCount > 0) blockers.push("A VS Code terminal command is still running.");
  if (record.taskExecutionCount > 0) blockers.push("A VS Code task is still running.");
  if (record.debugSessionCount > 0) blockers.push("A VS Code debug session is still running.");
  if (record.terminalProcessPendingCount > 0 || record.terminalProcessErrorCount > 0) {
    blockers.push("An integrated terminal process cannot be verified.");
  }
  for (const pid of record.terminalProcessIds) terminalRootPids.add(pid);
  return true;
}

function inspectProxyRecord({ record, name, now, processAlive, blockers, codexBlockers }) {
  const validationError = validateProxyRecord(record, name, now);
  if (validationError) {
    if (processAlive(processIdFromName(name))) {
      addCodexBlocker(`Codex relay ${name} is invalid (${validationError}).`, blockers, codexBlockers);
    }
    return { valid: false, healthy: false };
  }
  const proxyAlive = processAlive(record.proxyPid);
  const codexAlive = processAlive(record.codexPid);
  if (now - record.heartbeatAt > HEARTBEAT_STALE_MS) {
    if (proxyAlive || codexAlive) {
      addCodexBlocker(`Codex relay ${name} has a stale heartbeat.`, blockers, codexBlockers);
    }
    return { valid: true, healthy: false };
  }
  if (!record.running || !proxyAlive || !codexAlive) {
    addCodexBlocker(`Codex relay ${name} is not fully running.`, blockers, codexBlockers);
    return { valid: true, healthy: false };
  }
  if (!record.ready) {
    addCodexBlocker(`Codex relay ${name} has not completed protocol initialization.`, blockers, codexBlockers);
    return { valid: true, healthy: false };
  }
  if (record.protocolFault) {
    addCodexBlocker(`Codex relay ${name} reported a protocol fault.`, blockers, codexBlockers);
    return { valid: true, healthy: false };
  }
  if (record.uncertainCount > 0) {
    addCodexBlocker("A Codex thread is in an uncertain state.", blockers, codexBlockers);
    return { valid: true, healthy: false };
  }
  if (record.activeCount > 0) {
    addCodexBlocker("A Codex turn or thread is active.", blockers, codexBlockers);
  }
  return { valid: true, healthy: true };
}

function addCodexBlocker(message, blockers, codexBlockers) {
  blockers.push(message);
  codexBlockers.push(message);
}

module.exports = {
  inspectProxyRecord,
  inspectWindowRecord,
  processIdFromName,
  validateProxyRecord,
  validateWindowRecord,
};
