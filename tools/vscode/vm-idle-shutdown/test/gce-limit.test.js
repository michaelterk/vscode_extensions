"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { readGceLimitDeadline } = require("../src/gce-limit");

test("reads the current VM identity and calculates its GCE runtime-limit deadline", async () => {
  const fields = {
    "project/project-id": "example-project-123",
    "instance/name": "development-vm",
    "instance/zone": "projects/123456789012/zones/us-west1-b",
  };
  let described;
  const deadlineMs = await readGceLimitDeadline({
    metadata: async field => fields[field],
    describe: async identity => {
      described = identity;
      return {
        lastStartTimestamp: "2026-09-04T13:53:46.705-07:00",
        scheduling: { maxRunDuration: { seconds: "14400", nanos: 0 } },
      };
    },
  });

  assert.deepEqual(described, {
    project: "example-project-123",
    instance: "development-vm",
    zone: "us-west1-b",
  });
  assert.equal(deadlineMs, Date.parse("2026-09-05T00:53:46.705Z"));
});

test("omits the limit when GCE has no maximum runtime configured", async () => {
  const values = ["valid-project", "valid-instance", "projects/1/zones/us-west1-b"];
  let index = 0;
  const deadlineMs = await readGceLimitDeadline({
    metadata: async () => values[index++],
    describe: async () => ({ lastStartTimestamp: new Date().toISOString(), scheduling: {} }),
  });
  assert.equal(deadlineMs, null);
});
