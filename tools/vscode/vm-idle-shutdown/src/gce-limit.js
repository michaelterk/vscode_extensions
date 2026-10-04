"use strict";

const http = require("node:http");
const { execFile } = require("node:child_process");

const METADATA_ROOT = "http://metadata.google.internal/computeMetadata/v1";
const METADATA_TIMEOUT_MS = 1_500;
const GCLOUD_TIMEOUT_MS = 10_000;

function readMetadata(field) {
  return new Promise((resolve, reject) => {
    const request = http.get(
      `${METADATA_ROOT}/${field}`,
      { headers: { "Metadata-Flavor": "Google" } },
      response => {
        if (response.statusCode !== 200) {
          response.resume();
          reject(new Error(`GCE metadata returned HTTP ${response.statusCode}.`));
          return;
        }
        response.setEncoding("utf8");
        let body = "";
        response.on("data", chunk => {
          body += chunk;
          if (body.length > 1_024) request.destroy(new Error("GCE metadata response was too large."));
        });
        response.on("end", () => resolve(body.trim()));
        response.on("error", reject);
      },
    );
    request.setTimeout(
      METADATA_TIMEOUT_MS,
      () => request.destroy(new Error("GCE metadata request timed out.")),
    );
    request.on("error", reject);
  });
}

function describeInstance({ project, instance, zone }) {
  return new Promise((resolve, reject) => {
    execFile(
      "gcloud",
      [
        "compute",
        "instances",
        "describe",
        instance,
        `--project=${project}`,
        `--zone=${zone}`,
        "--format=json(lastStartTimestamp,scheduling.maxRunDuration.seconds,scheduling.maxRunDuration.nanos)",
      ],
      { timeout: GCLOUD_TIMEOUT_MS, windowsHide: true, maxBuffer: 32 * 1_024 },
      (error, stdout) => {
        if (error) {
          reject(new Error(`gcloud could not read this VM's runtime limit: ${error.message}`));
          return;
        }
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(new Error("gcloud returned an invalid VM description."));
        }
      },
    );
  });
}

function requireMatch(value, pattern, label) {
  if (!pattern.test(value)) throw new Error(`GCE metadata returned an invalid ${label}.`);
  return value;
}

async function readGceLimitDeadline({
  metadata = readMetadata,
  describe = describeInstance,
} = {}) {
  const [projectValue, instanceValue, zonePath] = await Promise.all([
    metadata("project/project-id"),
    metadata("instance/name"),
    metadata("instance/zone"),
  ]);
  const project = requireMatch(projectValue, /^[a-z][a-z0-9-]{4,61}[a-z0-9]$/, "project ID");
  const instance = requireMatch(instanceValue, /^[a-z](?:[-a-z0-9]{0,61}[a-z0-9])?$/, "instance name");
  const zone = requireMatch(zonePath.split("/").at(-1) || "", /^[a-z0-9-]+$/, "zone");
  const description = await describe({ project, instance, zone });
  const startedAtMs = Date.parse(description?.lastStartTimestamp);
  const seconds = Number(description?.scheduling?.maxRunDuration?.seconds);
  const nanos = Number(description?.scheduling?.maxRunDuration?.nanos || 0);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(nanos) || nanos < 0 || nanos >= 1e9) {
    throw new Error("GCE returned an invalid runtime limit.");
  }
  return startedAtMs + (seconds * 1_000) + (nanos / 1e6);
}

module.exports = { readGceLimitDeadline };
