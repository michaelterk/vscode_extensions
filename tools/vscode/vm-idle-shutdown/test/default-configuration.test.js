"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const manifest = require("../package.json");
const { ShutdownController } = require("../src/controller");

test("fixed countdown defaults are safe and bounded", () => {
  const properties = manifest.contributes.configuration.properties;
  const enabledSetting = properties["vmIdleShutdown.enabled"];
  assert.deepEqual(
    {
      default: properties["vmIdleShutdown.countdownMinutes"].default,
      minimum: properties["vmIdleShutdown.countdownMinutes"].minimum,
      maximum: properties["vmIdleShutdown.countdownMinutes"].maximum,
    },
    { default: 60, minimum: 60, maximum: 120 },
  );
  assert.equal(properties["vmIdleShutdown.shutdownMode"].default, "immediate");
  assert.equal(manifest.contributes.commands.some(({ command }) => command.includes("reset")), false);

  assert.equal(enabledSetting.default, false);

  const controller = new ShutdownController({
    vscode: {
      workspace: {
        getConfiguration: () => ({ get: (_key, fallback) => fallback }),
      },
    },
    activityStore: {},
    humanActivity: {},
    shutdownCommand: {},
    codexSetup: {},
    presenter: {},
    output: {},
  });

  assert.equal(controller.configuration().enabled, false);
  assert.equal(controller.configuration().shutdownMode, "immediate");
  assert.equal(controller.configuration().countdownDurationMs, 60 * 60_000);
  assert.equal(controller.configuration().gracePeriodMs, 30_000);
});
