"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { ShutdownSetup } = require("../src/shutdown-setup");
const command = ["/usr/bin/sudo", "-n", "/usr/sbin/shutdown", "-h", "now"];

test("permission check lists the exact command without executing it or using cached credentials", async () => {
  let invocation;
  const setup = new ShutdownSetup({ run: async (...args) => {
    if (args[1].includes("-ll")) return { stdout: "Sudoers entry:\nRunAsUsers: root\nOptions: !authenticate\nCommands:\n/usr/sbin/shutdown -h now" };
    invocation = args;
    return { stdout: "/usr/sbin/shutdown -h now\n" };
  } });
  assert.equal((await setup.check(command)).ready, true);
  assert.deepEqual(invocation.slice(0, 2), ["/usr/bin/sudo", ["-n", "-k", "-l", "--", "/usr/sbin/shutdown", "-h", "now"]]);
  assert.equal(invocation[2].timeout, 5000);
  assert.equal(invocation[2].maxBuffer, 16384);
});
for (const error of [
  Object.assign(new Error("Command failed"), { stderr: "sudo: a password is required\n" }),
  new Error("spawn sudo ENOENT"), new Error("permission check timed out"),
]) test(`setup preserves failure reason: ${error.stderr || error.message}`, async () => {
  const setup = new ShutdownSetup({ run: async () => { throw error; } });
  const result = await setup.check(command);
  assert.equal(result.ready, false);
  assert(result.message.includes(error.stderr?.trim() || error.message));
});
test("invalid and unsupported commands fail without spawning any executable", async () => {
  const setup = new ShutdownSetup({ run: async () => assert.fail("must not execute") });
  for (const value of [[], ["sudo", "-u", "root", "/usr/sbin/shutdown"], ["sudo", "-n", "shutdown"]]) {
    assert.equal((await setup.check(value)).ready, false);
  }
});
test("custom executable is checked for access without being run", async () => {
  let checked;
  const setup = new ShutdownSetup({ run: async () => assert.fail(), checkAccess: async file => { checked = file; } });
  assert.equal((await setup.check(["/usr/local/bin/power-off"])).ready, true);
  assert.equal(checked, "/usr/local/bin/power-off");
});
test("setup copies administrator instructions and retains the failure reason", async () => {
  let warning, copied;
  const setup = new ShutdownSetup({ username: "vmuser", run: async () => { throw new Error("password required"); } });
  assert.equal(await setup.show({
    window: { showWarningMessage: async message => { warning = message; return "Copy Setup Instructions"; } },
    env: { clipboard: { writeText: async text => { copied = text; } } },
  }, { appendLine() {}, show() {} }, command), false);
  assert.match(warning, /password required/);
  assert.match(copied, /vmuser ALL=\(root\) NOPASSWD: \/usr\/sbin\/shutdown -h now/);
});

for (const options of ["authenticate", "!authenticate"]) {
  test(`exact rule verifies passwordless flag ${options}`, async () => {
    const setup = new ShutdownSetup({ run: async (_file, args) => ({ stdout: args.includes("-ll")
      ? `Sudoers entry:\nRunAsUsers: root\nOptions: ${options}\nCommands:\n/usr/sbin/shutdown -h now`
      : "/usr/sbin/shutdown -h now\n" }) });
    assert.equal((await setup.check(command)).ready, options === "!authenticate");
  });
}
test("unrelated NOPASSWD rule cannot approve a password-protected shutdown", async () => {
  const setup = new ShutdownSetup({ run: async (_file, args) => ({ stdout: args.includes("-ll")
    ? "Sudoers entry:\nRunAsUsers: root\nOptions: !authenticate\nCommands:\n/usr/bin/true\nSudoers entry:\nRunAsUsers: root\nOptions: authenticate\nCommands:\n/usr/sbin/shutdown -h now"
    : "/usr/sbin/shutdown -h now\n" }) });
  assert.equal((await setup.check(command)).ready, false);
});

test("later wildcard permissions cannot incorrectly verify passwordless shutdown", async () => {
  const setup = new ShutdownSetup({ run: async (_file, args) => ({ stdout: args.includes("-ll")
    ? "Sudoers entry:\nRunAsUsers: root\nOptions: !authenticate\nCommands:\nALL\nSudoers entry:\nRunAsUsers: root\nOptions: authenticate\nCommands:\n/usr/sbin/shutdown *"
    : "/usr/sbin/shutdown -h now\n" }) });
  assert.equal((await setup.check(command)).ready, false);
});
