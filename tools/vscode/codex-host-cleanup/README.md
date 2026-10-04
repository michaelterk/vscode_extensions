# Codex Host Cleanup

A small Linux workspace extension that lets you inspect and stop other VS Code
extension hosts when they keep local Codex chats locked after a reconnect,
window replacement, or extension update.

The cleanup action appears in the official Codex view title as a one-click
**Stop Other Lock-Holding Hosts…** control. It is also available from the
Command Palette as **Codex: Stop Other Lock-Holding Hosts…** and from the Codex
webview context menu.

VS Code does not let a companion extension inject an item into another
extension's private webview popover, so the Codex gear menu itself cannot be
extended. The view-title action is the nearest supported, always-visible
placement.

## Safety

The extension:

- supports Linux workspace/remote extension hosts with `/usr/bin/python3`,
  Python pidfd APIs, and kernel pidfd support; activation checks these
  prerequisites and cleanup fails closed when they are unavailable;
- scans same-user processes through `/proc` in a worker without reading chat
  contents;
- preserves the extension host executing the cleanup command;
- lists only other VS Code extension hosts whose descendant `codex app-server`
  process currently holds an advisory thread-writer lock;
- labels the list as other lock-holding hosts, shows process working-directory
  hints plus host and Codex process IDs, and requires an explicit selection;
- asks for modal confirmation before sending `SIGTERM`;
- prevents cleanup operations across profiles and VS Code installations from
  overlapping through a secure per-user kernel lock that releases automatically
  if its helper process exits;
- opens a Linux pidfd while holding the kernel cleanup lock, then revalidates
  the exact displayed host, app-server, and lock identities immediately before
  signaling, so PID reuse cannot redirect `SIGTERM`;
- verifies host exit and each lock inode's disappearance from `/proc/locks`
  before reporting success;
  and
- never escalates to `SIGKILL` when a host does not exit cleanly.

The extension cannot infer whether another connected VS Code window is stale.
Active windows therefore appear as other lock-holding hosts too. Stopping a
selected extension host can end active Codex turns and other extension work in
that window. Select only process IDs you intend to stop; the confirmation
repeats the exact host IDs before anything is stopped.

## Development

```bash
npm run check
```

From the repository root, build and install this extension with:

```sh
npm ci
npm run package -- codex-host-cleanup
node scripts/install.mjs codex-host-cleanup
```

See the [repository installation guide](https://github.com/michaelterk/vscode_extensions#install) for profiles
and local/remote placement. Packages are stored in root `vsix/`.

Reload the VS Code window after installation. Diagnostics are written to the
`Codex Host Cleanup` output channel and contain only counts and sanitized
failure categories, never thread IDs, lock paths, titles, prompts, responses,
or credentials.
