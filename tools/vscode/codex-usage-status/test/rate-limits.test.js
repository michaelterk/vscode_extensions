"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  allWindows,
  formatDuration,
  formatPercent,
  mergeRateLimitUpdate,
  severity,
  statusText,
} = require("../src/rate-limits");

const result = {
  rateLimits: {
    limitId: "codex",
    limitName: null,
    primary: { usedPercent: 24.4, windowDurationMins: 300, resetsAt: 2_000_000_000 },
    secondary: { usedPercent: 61.2, windowDurationMins: 10_080, resetsAt: 2_000_100_000 },
    planType: "pro",
    rateLimitReachedType: null,
  },
  rateLimitsByLimitId: {},
  rateLimitResetCredits: null,
};

test("formats quota durations without assuming fixed window types", () => {
  assert.equal(formatDuration(15, "Primary"), "15m");
  assert.equal(formatDuration(300, "Primary"), "5h");
  assert.equal(formatDuration(1_440, "Primary"), "1d");
  assert.equal(formatDuration(10_080, "Primary"), "1w");
  assert.equal(formatDuration(null, "Primary"), "Primary");
});

test("renders compact remaining and used status text", () => {
  assert.equal(statusText(result), "$(pulse) Codex 5h 75.6% · 1w 38.8%");
  assert.equal(statusText(result, "used"), "$(pulse) Codex 5h 24.4% · 1w 61.2%");
});

test("shows endpoint fractions without inventing decimal places", () => {
  assert.equal(formatPercent(99), "99");
  assert.equal(formatPercent(99.5), "99.5");
  assert.equal(formatPercent(99.54), "99.54");
  assert.equal(formatPercent(99.546), "99.55");

  const fractionalResult = {
    rateLimits: {
      ...result.rateLimits,
      primary: { ...result.rateLimits.primary, usedPercent: 0.46 },
      secondary: null,
    },
  };
  assert.equal(statusText(fractionalResult), "$(pulse) Codex 5h 99.54% left");
});

test("derives severity from usage and reached states", () => {
  assert.equal(severity(result, 80, 95), "normal");
  assert.equal(severity(result, 60, 95), "warning");
  assert.equal(severity(result, 40, 60), "critical");
});

test("merges partial App Server notifications without dropping window fields", () => {
  const merged = mergeRateLimitUpdate(result, {
    limitId: "codex",
    primary: { usedPercent: 30 },
  });
  assert.equal(merged.rateLimits.primary.usedPercent, 30);
  assert.equal(merged.rateLimits.primary.windowDurationMins, 300);
  assert.equal(merged.rateLimits.secondary.usedPercent, 61.2);
});

test("deduplicates the canonical bucket from the multi-bucket view", () => {
  const withBuckets = {
    ...result,
    rateLimitsByLimitId: {
      codex: result.rateLimits,
      review: {
        limitId: "review",
        limitName: "Code review",
        primary: { usedPercent: 10, windowDurationMins: 60, resetsAt: null },
        secondary: null,
      },
    },
  };
  assert.deepEqual(allWindows(withBuckets).map((window) => window.label), ["5h", "1w", "1h"]);
});
