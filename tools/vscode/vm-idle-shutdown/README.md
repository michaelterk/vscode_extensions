# VM Shutdown Timer

On **macOS and Windows**, this extension is a reminder timer. It shows a
countdown and a notification at zero. It never powers off the computer, applies
a machine-runtime limit, reads GCE metadata, or configures Codex activity guards.

Click **Timer off** in the status bar, or run **Timer: Start Reminder Timer**.
The menu can restart the countdown, extend it by 60, 30, or 15 minutes, set a
one-minute reminder, or stop it. The initial duration uses
`vmIdleShutdown.countdownMinutes` (60–120 minutes). Desktop timers start off and
ignore all automatic-shutdown settings. The countdown is saved for the current
VS Code workspace; reopening resumes it. An expired countdown not yet announced
shows one notification on reopening, and an already announced deadline stays
silent. There is no GCE `LIMIT` on desktops.

The sections below describe **Linux VM shutdown**. That behavior is unchanged.

A standalone VS Code extension for Linux remote VMs. It runs a fixed countdown
of 60 to 120 minutes and shows the remaining time to the second in the status
bar, including `60:00` or `120:00` at reset. The timer changes to the theme's warning color at `15:00`, its error color at `05:00`, and blinks red during
the final 60 seconds. On GCE, the same label appends `LIMIT: hh:mm:ss`, calculated
once per remote extension activation from the VM's last start timestamp and
configured maximum runtime. The shared label follows whichever countdown expires
first: warning at 15 minutes, red at 5 minutes, and blinking red during the final
60 seconds. `LIMIT` still controls these colors when the main timer is disabled
or waiting for idle.

The local VM Shutdown Client never closes or reloads VS Code windows,
disconnects SSH, or blocks reconnection, including when heartbeats stop or
`LIMIT` expires. The VM timer can still power off the VM, which ends its SSH
connections. Disable automatic shutdown if the VM must stay running; a separate
GCE maximum runtime can still stop it.

At `15:00`, `05:00`, and `01:00`, it plays two VS Code terminal-bell sounds.
From `00:30` it rings every five seconds, from `00:10` every second, and it
rings three times immediately before the shutdown command. Every ring also
flashes the timer item. An explicit user setting that disables
`accessibility.signals.terminalBell` continues to take precedence.

Click the status-bar timer to open its menu (VS Code does not expose long-press
events for status-bar items):

- **Extend by 60 minutes**, **30 minutes**, or **15 minutes** adds the selected
  duration to the remaining time, or starts it from now if the timer has expired.
- **Shutdown now** sets the timer to `01:00`.

All actions preserve the enabled setting and shutdown mode. They do not extend
the GCE `LIMIT`. Dismissing the menu leaves the timer unchanged.

Typing, editing, terminal commands, tasks, debug sessions, Codex work, setting
changes, and VS Code reloads do not reset or pause it.

Automatic shutdown starts disabled. Two modes are available:

- `immediate` runs the configured shutdown command at `00:00`.
- `graceful` waits after `00:00` for VS Code, integrated VS Code terminals,
  tasks, debug sessions, and local Codex activity to end. It then shows a final
  `00:30` countdown and shuts down if those guards stay idle.

## Requirements

- Linux VM host and VS Code 1.96 or newer.
- The official OpenAI Codex extension if Codex is used in VS Code.
- A non-interactive shutdown command. The default is
  `/usr/bin/sudo -n /usr/sbin/shutdown -h now`.

This workspace extension runs on the remote VM. It observes interaction inside
all connected VS Code windows for the same Linux user where this extension is
enabled, across VS Code profiles. It does not claim to detect keyboard or mouse
activity in unrelated desktop applications, separate SSH clients, disabled
profiles, or other OS users.

## Set up

1. Install `vsix/vm-shutdown-client-0.1.3.vsix` **locally** in VS Code.
   Existing installations must update the local companion to remove its old
   window-closing behavior.
2. In VS Code, run `Extensions: Install from VSIX...` and select
   `vsix/vm-idle-shutdown-0.4.1.vsix`. Install it on the remote VM when VS Code
   shows a local-versus-remote choice.
3. Run **VM Idle Shutdown: Check Shutdown Setup** and complete the
   [administrator permission setup](#shutdown-permission-setup) if needed.
4. Choose a countdown from 60 to 120 minutes and select `immediate` or
   `graceful` shutdown mode in Settings.
5. Run `VM Idle Shutdown: Enable Automatic Shutdown`.

Installing the extension leaves automatic shutdown disabled. Enabling it starts
the first fixed countdown. The status bar shows `mm:ss`; click it for timer actions.

For graceful mode with Codex, run `VM Idle Shutdown: Set Up Codex Activity
Guard` instead of the normal enable command. Setup selects graceful mode,
enables the timer, and asks you to reload. After reload, run `VM Idle Shutdown:
Run Safety Check (No Shutdown)` to verify the VS Code, integrated terminal, and
Codex monitors.

The setup command routes the official Codex extension, Codex Usage Status, and
Codex Chat Pins when installed through a transparent executable relay. The
relay forwards App Server bytes unchanged and records only process IDs,
heartbeats, lifecycle readiness, active counts, fault state, and timestamps. It
does not persist prompts, responses, tool arguments, or transcript contents.

Codex requires a reload because its App Server process is created at extension
startup. Use `VM Idle Shutdown: Remove Codex Activity Guard` before removing this
extension if you want to restore the prior Codex executable settings.

## Shutdown permission setup

On Linux, startup checks shutdown permission without executing shutdown.
Missing permission shows **Setup required** and blocks shutdown, including
when an existing setting enables the timer. Enabling the timer and setting up
the Codex guard also require a passing check.

Run **VM Idle Shutdown: Check Shutdown Setup** to verify permission and copy
administrator instructions. For the default command, an administrator runs:

```sh
sudo visudo -f /etc/sudoers.d/vm-idle-shutdown
```

Add the exact rule for the VM user (replace the example username):

```sudoers
michaelterkowski ALL=(root) NOPASSWD: /usr/sbin/shutdown -h now
```

Validate with `sudo visudo -c`, then run **Check Shutdown Setup** again.
The extension never edits sudoers or executes shutdown as a test.
Sudo checks list permissions with cached credentials disabled and require an
explicit passwordless rule for the exact command or ALL. Complex wildcard
policies that cannot be verified require an exact rule. Custom commands without
sudo are checked for executable access; they own their authorization and
non-interactive behavior. Sudo commands must use `sudo -n` followed by an
absolute executable path.

After repairing setup, extend an expired timer before enabling it. Updates
retain settings and deadlines; an enabled expired timer can shut down after
permission is restored. Shutdown failures include stdout and stderr (last 8,192 characters), or an
explicit explanation that no error output was provided. Launch failures and
signals identify the actual reason.

## Configure the timer

The main settings are:

```json
{
  "vmIdleShutdown.enabled": false,
  "vmIdleShutdown.countdownMinutes": 60,
  "vmIdleShutdown.shutdownMode": "immediate",
  "vmIdleShutdown.checkIntervalSeconds": 10,
  "vmIdleShutdown.shutdownCommand": [
    "/usr/bin/sudo",
    "-n",
    "/usr/sbin/shutdown",
    "-h",
    "now"
  ]
}
```

`countdownMinutes` accepts whole values from 60 through 120. Changing it does
not change the active deadline. Menu extensions add a full hour even when the
result exceeds 120 minutes. The absolute deadline is shared by all
connected VS Code windows and profiles for the Linux user and survives extension
host or window reloads during the current VM boot. Reboot clears it.

Changing `shutdownMode` also leaves the active deadline unchanged.

For the default command, follow [Shutdown permission setup](#shutdown-permission-setup).

The extension executes this array directly without a shell.

## Shutdown modes

`immediate` runs the shutdown command when the fixed timer reaches `00:00`. It
does not wait for editor, terminal, task, debug, or Codex activity.
On startup it also removes obsolete Codex relay overrides left by guarded mode.

`graceful` waits after `00:00` until every existing activity guard is clear:

- Every connected VS Code window is inactive.
- No command is running in an integrated VS Code terminal, including live child
  processes started from that terminal.
- No VS Code task or debug session is running.
- No Codex turn, subagent-bearing thread, approval wait, or user-input wait is
  active.
- Every expected Codex relay is configured, initialized, alive, and
  protocol-clean.
- No activity heartbeat is stale, invalid, malformed, or future-dated.
- No unmonitored local `codex` process exists.
- The shutdown command is valid.

The main fixed deadline is never changed by activity or a blocked guard.

When all graceful guards are clear, the extension starts a `00:30` final
countdown. Any new VS Code, integrated-terminal, task, debug, or Codex activity
cancels only that final countdown; graceful waiting resumes without resetting
the main deadline.

At the end, one VS Code window acquires an exclusive shutdown lock and runs two
fresh safety samples. Activity generations must match. Every participating
window and Codex relay must acknowledge the same shutdown intent, and activity
publishes a synchronous inhibitor. The inhibitor and owned intent are checked
again immediately before command launch. A stale shutdown lock is never
reclaimed automatically; reboot clears it, avoiding a two-owner race.

Cloud Codex tasks do not run on the VM and are not interrupted by powering off
the VM. Local Codex CLI sessions that use the configured relay are monitored;
other local agent vendors are outside the contract. Arbitrary non-VS-Code background services are outside this extension's
activity contract; add their own stop policy or VM-level inhibitor when needed.
No VS Code-only design can provide an absolute guarantee for work that does not
publish activity to it. The cooperative intent protocol makes the observed-input
race very small, but only an OS-level coordinator with atomic inhibitor semantics
can make the final cross-process handoff mathematically race-free.

The extension shuts down from inside the guest and does not require `gcloud`.
Using the guest command avoids embedding a project, zone, instance name, and
cloud credential in the extension.

## Commands

- `VM Idle Shutdown: Show Shutdown Timer Status`
- `VM Idle Shutdown: Run Safety Check (No Shutdown)`
- `VM Idle Shutdown: Set Up Codex Activity Guard`
- `VM Idle Shutdown: Remove Codex Activity Guard`
- `VM Idle Shutdown: Enable Automatic Shutdown`
- `VM Idle Shutdown: Disable Automatic Shutdown`

Diagnostic output is available in the `VM Idle Shutdown` output channel. It
contains safety states and process IDs, never protocol payloads.

## Development

```bash
npm run check
```

Also run `npm test --prefix client` for the local companion.

The test suite uses Node's built-in test runner and has no runtime dependencies.
From the repository root, build both packages with:

```sh
npm ci
npm run package -- vm-shutdown-client vm-idle-shutdown
```

The packages are written to root `vsix/`. Follow the
[installation guide](https://github.com/michaelterk/vscode_extensions#install) to install the companion locally
and the timer on the remote VM.
