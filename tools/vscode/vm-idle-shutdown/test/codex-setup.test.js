"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { CodexSetup, shellQuote } = require("../src/codex-setup");

test("quotes apostrophes for the generated POSIX launcher", () => {
  assert.equal(shellQuote("/tmp/it's/codex"), `'/tmp/it'"'"'s/codex'`);
});

test("generates an executable relay launcher with explicit paths", async (t) => {
  const storagePath = await fs.mkdtemp(path.join(os.tmpdir(), "vm-idle-setup-"));
  t.after(() => fs.rm(storagePath, { recursive: true, force: true }));
  const setup = new CodexSetup({
    vscode: {},
    context: { globalStorageUri: { fsPath: storagePath } },
    output: { appendLine() {} },
    stateDirectory: path.join(storagePath, "activity"),
  });
  await setup.writeRelayFiles("/bin/echo");
  const launcher = await fs.readFile(setup.launcherPath, "utf8");
  assert.match(launcher, /^#!\/bin\/sh\n/);
  assert.match(launcher, /VM_IDLE_SHUTDOWN_REAL_CODEX='\/bin\/echo'/);
  assert.match(launcher, /exec '.*node' '.*codex-proxy\.js' "\$@"/);
  assert.equal((await fs.stat(setup.launcherPath)).mode & 0o700, 0o700);
  assert.equal((await fs.stat(path.join(storagePath, "constants.js"))).mode & 0o777, 0o600);
  assert.equal((await fs.stat(path.join(storagePath, "shutdown-intent.js"))).mode & 0o777, 0o600);
});

test("removes only relay overrides when immediate mode no longer needs them", async () => {
  const updates = [];
  const relayPath = "/tmp/vm-idle/codex-activity-relay";
  const values = new Map([
    ["chatgpt.cliExecutable", relayPath],
    ["codexUsageStatus.codexPath", "/workspace/codex"],
  ]);
  const globalValues = new Map([
    ["chatgpt.cliExecutable", "/opt/codex"],
    ["codexUsageStatus.codexPath", relayPath],
  ]);
  const vscode = {
    ConfigurationTarget: { Global: "global" },
    extensions: {
      getExtension: id => id === "openai.chatgpt" || id === "portfolio-mix-tools.codex-usage-status"
        ? {}
        : undefined,
    },
    workspace: {
      getConfiguration: section => ({
        get: setting => values.get(`${section}.${setting}`),
        inspect: setting => ({ globalValue: globalValues.get(`${section}.${setting}`) }),
        update: async (setting, value, target) => updates.push({ section, setting, value, target }),
      }),
    },
  };
  const setup = new CodexSetup({
    vscode,
    context: {
      globalStorageUri: { fsPath: "/tmp/vm-idle" },
      globalState: {
        get: () => ({ "codexUsageStatus.codexPath": undefined }),
        update: async () => {},
      },
    },
    output: { appendLine() {} },
    stateDirectory: "/tmp/vm-idle/activity",
  });

  assert.equal(await setup.removeUnusedRelayOverrides(), true);
  assert.deepEqual(updates, [{
    section: "codexUsageStatus",
    setting: "codexPath",
    value: undefined,
    target: "global",
  }]);
});
