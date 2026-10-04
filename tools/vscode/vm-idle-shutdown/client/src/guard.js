"use strict";

function validateRemoteWorkspace(vscode) {
  if (vscode.env.remoteName !== "ssh-remote") return;
  const uris = [vscode.workspace.workspaceFile, ...(vscode.workspace.workspaceFolders || []).map(folder => folder.uri)];
  for (const uri of uris) {
    if (uri?.scheme !== "vscode-remote" || !uri.authority.startsWith("ssh-remote+")) continue;
    if (uri.authority.slice("ssh-remote+".length)) return;
  }
  throw new Error("Cannot identify this SSH host; open its remote folder before enabling shutdown.");
}

class ClientGuard {
  constructor({ vscode }) {
    this.vscode = vscode;
  }

  // Keep the remote timer's command protocol without controlling its SSH session.
  heartbeat() { return true; }

  setLimit(deadline) {
    if (!Number.isFinite(deadline) || deadline <= 0) throw new Error("Invalid VM runtime limit.");
    return this.acknowledge();
  }

  arm() { return this.acknowledge(); }
  cancel() { return this.acknowledge(); }

  acknowledge() {
    validateRemoteWorkspace(this.vscode);
    return true;
  }
}

module.exports = { ClientGuard, validateRemoteWorkspace };
