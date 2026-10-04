# VS Code extensions

Standalone VS Code extensions with ready-to-install packages in [vsix/](vsix/).
Install an extension once for the appropriate VS Code profile and extension host;
it can then run in other workspaces without this repository being open.

| Extension | Purpose | Where it runs |
| --- | --- | --- |
| [Codex Usage Status](tools/vscode/codex-usage-status/) | Codex rate-limit windows in the status bar | Workspace host; requires a ChatGPT-backed Codex sign-in and CLI |
| [Codex Chat Pins](tools/vscode/codex-chat-pins/) | Pin and reopen Codex conversations | Workspace host with the Codex CLI; official Codex extension for its sidebar |
| [Codex Host Cleanup](tools/vscode/codex-host-cleanup/) | Select and stop other extension hosts holding Codex chat locks | Linux workspace host with `/proc`, `/usr/bin/python3`, and Python/kernel pidfd support |
| [VM Shutdown Timer](tools/vscode/vm-idle-shutdown/) | Countdown and zero alert on macOS/Windows; fixed or guarded shutdown on Linux | Desktop reminders run locally. Linux shutdown needs the companion and a permitted shutdown command |
| [VM Shutdown Client](tools/vscode/vm-idle-shutdown/client/) | Command compatibility companion for the timer | Local VS Code UI host |

All require VS Code 1.96 or newer. Keep the existing extension IDs under the
`portfolio-mix-tools` publisher when upgrading. These packages are distributed
through this repository; the installation commands do not require Marketplace
publication.

## Install

Clone this repository, or download the chosen `.vsix` from [vsix/](vsix/).
In VS Code, run **Extensions: Install from VSIX…** and select the file. Reload
the window if prompted. The repository folder does not need to be your workspace.

For local Codex work, install `codex-usage-status-0.1.1.vsix` and
`codex-chat-pins-0.1.5.vsix` in local VS Code. For remote Codex work, install
them on the host where Codex runs instead.

For a local reminder timer on macOS or Windows, also install
`vm-shutdown-client-0.1.3.vsix` (the compatibility dependency) and
`vm-idle-shutdown-0.4.0.vsix`. Click **Timer off** or run **Timer: Start Reminder
Timer**. It shows an alert at zero, never powers off the computer, and has no
machine-runtime or GCE `LIMIT`. Its countdown is saved per workspace and starts
off; shutdown settings do not enable it. The companion does not control local
windows or connections.

For optional Linux VM shutdown:

1. In local VS Code, install `vm-shutdown-client-0.1.3.vsix`.
2. Connect to the Linux VM and install `vm-idle-shutdown-0.4.0.vsix` on that
   remote host. The companion stays local.
3. Read the timer's [setup and safety behavior](tools/vscode/vm-idle-shutdown/README.md#set-up)
   before enabling it. Automatic shutdown starts **disabled**. Existing user
   settings are retained when updating; installing an update does not reset them.

On Linux, the timer's default `immediate` mode powers off the VM when the timer expires.
Its optional `graceful` mode waits for the documented VS Code and Codex activity
guards. The local companion does not close windows, disconnect SSH, or block
reconnection. On GCE, the timer can also display the connected VM's configured
maximum runtime; that separate cloud limit can stop the VM independently.

The cleanup extension requires explicit host selection and confirmation before
stopping another extension host; that action can interrupt its active work.

### Command line and profiles

With Node.js 22.14+ and VS Code's `code` command on `PATH`, run from the clone:

```sh
node scripts/install.mjs codex-usage-status codex-chat-pins
node scripts/install.mjs vm-shutdown-client vm-idle-shutdown
node scripts/install.mjs codex-usage-status codex-chat-pins --profile "Work"
```

The installer reads the current package version from each manifest and requires
explicit extension names. It does not build packages, enable shutdown, change
settings, or install every extension. Node dependencies are unnecessary for
installing the committed VSIX files. You can also call the script by its absolute
path from any directory.

For a specific profile, supply `--profile`; VS Code creates the profile if it
does not exist. GUI installation applies to the profile being used. Extensions
installed on one remote host are not automatically installed on another.
In a Remote-SSH window, use the Extensions view to verify each extension's
local/remote location. For CLI installation, run `code` on the intended host;
the local companion must be installed through local VS Code.

On macOS, **Shell Command: Install 'code' command in PATH** makes the CLI
available. On Windows, the helper resolves the standard `code.cmd` installation
to VS Code's native executable and CLI, preserving spaces in paths and arguments.
The GUI works without Node or CLI setup.

See VS Code's [VSIX installation](https://code.visualstudio.com/docs/configure/extensions/extension-marketplace#_install-from-a-vsix),
[profile CLI options](https://code.visualstudio.com/docs/configure/command-line), and
[remote extension locations](https://code.visualstudio.com/docs/remote/ssh#_managing-extensions).

## Updates

VSIX installation disables extension auto-update by default. VS Code's built-in
update service uses the Marketplace; it does not watch GitHub commits. To update
from this repository, pull the new files and install your selected packages again:

```sh
git pull --ff-only
node scripts/install.mjs codex-usage-status --profile "Work"
```

Update the timer's companion locally and the timer remotely using the same host
placement as the initial install. New source versions need a manifest version
bump and rebuilt VSIX committed to `vsix/` before this workflow can install them.
Keep only the current package for each extension in that directory.

Fully automatic updates would require Marketplace distribution or a separately
configured updater. This repository has no background or folder-open installer.
See VS Code's [extension update behavior](https://code.visualstudio.com/docs/configure/extensions/extension-marketplace#_extension-auto-update).

## Build and check

Node.js 22.14+ is required. Install the pinned packaging dependency, then build
all packages or select one:

```sh
npm ci
npm run package
npm run package -- codex-usage-status
```

Packages are written to root `vsix/`, outside the extension directories. Runtime
source and metadata are included; tests, development scripts, nested companion
source, dependencies, and existing VSIX files are excluded.

```sh
npm test
npm run check
npm --prefix tools/vscode/codex-usage-status run check
npm --prefix tools/vscode/vm-idle-shutdown/client test
```

`npm test` checks the installer using mocks. `npm run check` runs the installer
tests and each extension's syntax and unit checks. Run the full check on Linux
with `/usr/bin/python3`, Python/kernel pidfd support, and `/proc`; Codex Host
Cleanup's safety tests exercise those real OS primitives. The other extensions
can be checked individually on their supported development hosts. Existing 90%
line-coverage gates remain in place for their original source domains. Provider
calls and shutdown commands in the unit suites use test doubles. Signed-in App
Server integration probes remain explicit commands in the Codex extension docs.

Open `vscode-extensions.code-workspace`, or the repository folder, for
**Extensions: Package all**, **Extensions: Install selected**, and
**Extensions: Check** tasks. Tasks run only when selected. The install task uses
the CLI's default profile; use the command line for a named profile and the GUI
when choosing between local and remote installation.

The existing `UNLICENSED` / all-rights-reserved licensing is retained.
