"use strict";

function clampPercent(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.min(100, Math.max(0, numeric)) : 0;
}

function formatDuration(minutes, fallback) {
  if (!Number.isFinite(minutes) || minutes <= 0) {
    return fallback;
  }
  if (minutes % 10_080 === 0) {
    return `${minutes / 10_080}w`;
  }
  if (minutes % 1_440 === 0) {
    return `${minutes / 1_440}d`;
  }
  if (minutes % 60 === 0) {
    return `${minutes / 60}h`;
  }
  return `${minutes}m`;
}

function windowView(snapshot, window, role) {
  if (!window) {
    return null;
  }
  const usedPercent = clampPercent(window.usedPercent);
  return {
    bucketId: snapshot.limitId || "codex",
    bucketLabel: snapshot.limitName || (snapshot.limitId === "codex" ? "Codex" : snapshot.limitId) || "Codex",
    role,
    label: formatDuration(window.windowDurationMins, role === "primary" ? "Primary" : "Secondary"),
    usedPercent,
    remainingPercent: 100 - usedPercent,
    resetsAt: Number.isFinite(window.resetsAt) ? window.resetsAt : null,
    planType: snapshot.planType || null,
    reachedType: snapshot.rateLimitReachedType || null,
  };
}

function snapshotWindows(snapshot) {
  if (!snapshot) {
    return [];
  }
  return [
    windowView(snapshot, snapshot.primary, "primary"),
    windowView(snapshot, snapshot.secondary, "secondary"),
  ].filter(Boolean);
}

function canonicalSnapshot(result) {
  if (result?.rateLimits) {
    return result.rateLimits;
  }
  return Object.values(result?.rateLimitsByLimitId || {}).find(Boolean) || null;
}

function statusWindows(result) {
  return snapshotWindows(canonicalSnapshot(result));
}

function allWindows(result) {
  const snapshots = [];
  const seenIds = new Set();
  const canonical = canonicalSnapshot(result);
  if (canonical) {
    snapshots.push(canonical);
    if (canonical.limitId) {
      seenIds.add(canonical.limitId);
    }
  }
  for (const snapshot of Object.values(result?.rateLimitsByLimitId || {})) {
    if (snapshot && (!snapshot.limitId || !seenIds.has(snapshot.limitId))) {
      snapshots.push(snapshot);
      if (snapshot.limitId) {
        seenIds.add(snapshot.limitId);
      }
    }
  }
  return snapshots.flatMap(snapshotWindows);
}

function mergeWindow(previous, update) {
  if (!previous) {
    return update || null;
  }
  if (!update) {
    return previous;
  }
  return { ...previous, ...update };
}

function mergeSnapshot(previous, update) {
  if (!previous) {
    return update;
  }
  return {
    ...previous,
    ...update,
    primary: mergeWindow(previous.primary, update.primary),
    secondary: mergeWindow(previous.secondary, update.secondary),
  };
}

function mergeRateLimitUpdate(result, update) {
  if (!update) {
    return result;
  }
  const previous = result || {};
  const canonical = mergeSnapshot(previous.rateLimits, update);
  const byId = { ...(previous.rateLimitsByLimitId || {}) };
  if (update.limitId) {
    byId[update.limitId] = mergeSnapshot(byId[update.limitId], update);
  }
  return {
    ...previous,
    rateLimits: canonical,
    rateLimitsByLimitId: Object.keys(byId).length ? byId : null,
  };
}

function formatPercent(value) {
  return Number(value).toFixed(2).replace(/\.00$/, "").replace(/(\.\d)0$/, "$1");
}

function statusText(result, mode = "remaining") {
  const windows = statusWindows(result);
  if (!windows.length) {
    return "$(pulse) Codex: no usage data";
  }
  const values = windows.map((window) => {
    const percent = mode === "used" ? window.usedPercent : window.remainingPercent;
    return `${window.label} ${formatPercent(percent)}%`;
  });
  const suffix = windows.length === 1 ? (mode === "used" ? " used" : " left") : "";
  return `$(pulse) Codex ${values.join(" · ")}${suffix}`;
}

function severity(result, warningThreshold, criticalThreshold) {
  const windows = statusWindows(result);
  if (windows.some((window) => window.reachedType || window.usedPercent >= criticalThreshold)) {
    return "critical";
  }
  if (windows.some((window) => window.usedPercent >= warningThreshold)) {
    return "warning";
  }
  return "normal";
}

module.exports = {
  allWindows,
  formatDuration,
  formatPercent,
  mergeRateLimitUpdate,
  severity,
  statusText,
  statusWindows,
};
