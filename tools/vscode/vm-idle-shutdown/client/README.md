# VM Shutdown Client

Install this companion locally alongside VM Shutdown Timer on the remote VM.
It acknowledges the timer's commands for compatibility. It never closes or
reloads VS Code windows, disconnects SSH, or blocks reconnection. Missing
heartbeats, shutdown notifications, and runtime limits have no local side effects.

The VM timer can still power off the VM, which ends its SSH connections.
Disable automatic shutdown if the VM must stay running.

Use the [repository installation guide](https://github.com/michaelterk/vscode_extensions#install) to install
the committed package from root `vsix/` in local VS Code. Build it from the
repository root with `npm run package -- vm-shutdown-client` after `npm ci`.
