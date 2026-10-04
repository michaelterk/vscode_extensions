"use strict";

class HumanActivityMonitor {
  constructor({ vscode, now = () => Date.now(), onActivity = () => {}, shouldTrackTerminal = () => true }) {
    this.vscode = vscode;
    this.now = now;
    this.onActivity = onActivity;
    this.shouldTrackTerminal = shouldTrackTerminal;
    this.lastActivityAt = this.now();
    this.activitySequence = 0;
    this.activitySupported = "active" in this.vscode.window.state;
    this.active = this.activitySupported ? this.vscode.window.state.active : null;
    this.terminalExecutions = new Set();
    this.terminalProcesses = new Map();
    this.taskExecutions = new Set(this.vscode.tasks?.taskExecutions || []);
    this.debugSessions = new Set();
    if (this.vscode.debug?.activeDebugSession) {
      this.debugSessions.add(this.vscode.debug.activeDebugSession);
    }
    this.disposables = [];
  }

  start() {
    this.listen(this.vscode.window.onDidChangeWindowState, (state) => {
      this.active = this.activitySupported ? state.active : null;
      this.recordActivity();
    });

    const simpleEvents = [
      this.vscode.window.onDidChangeActiveTextEditor,
      this.vscode.window.onDidChangeTextEditorSelection,
      this.vscode.window.onDidChangeTextEditorVisibleRanges,
      this.vscode.window.onDidChangeActiveNotebookEditor,
      this.vscode.window.onDidChangeNotebookEditorSelection,
      this.vscode.window.onDidChangeNotebookEditorVisibleRanges,
      this.vscode.window.onDidChangeActiveTerminal,
      this.vscode.workspace.onDidChangeTextDocument,
      this.vscode.workspace.onDidSaveTextDocument,
      this.vscode.workspace.onDidCreateFiles,
      this.vscode.workspace.onDidDeleteFiles,
      this.vscode.workspace.onDidRenameFiles,
    ];
    for (const event of simpleEvents) {
      this.listen(event, () => this.recordActivity());
    }

    for (const terminal of this.vscode.window.terminals || []) {
      this.trackTerminal(terminal);
    }
    this.listen(this.vscode.window.onDidOpenTerminal, (terminal) => {
      if (!this.shouldTrackTerminal(terminal)) return;
      this.trackTerminal(terminal);
      this.recordActivity();
    });
    this.listen(this.vscode.window.onDidCloseTerminal, (terminal) => {
      if (this.terminalProcesses.delete(terminal)) this.recordActivity();
    });

    this.listen(this.vscode.window.onDidStartTerminalShellExecution, (event) => {
      this.terminalExecutions.add(event.execution);
      this.recordActivity();
    });
    this.listen(this.vscode.window.onDidEndTerminalShellExecution, (event) => {
      this.terminalExecutions.delete(event.execution);
      this.recordActivity();
    });
    this.listen(this.vscode.tasks?.onDidStartTask, (event) => {
      this.taskExecutions.add(event.execution);
      this.recordActivity();
    });
    this.listen(this.vscode.tasks?.onDidEndTask, (event) => {
      this.taskExecutions.delete(event.execution);
      this.recordActivity();
    });
    this.listen(this.vscode.debug?.onDidStartDebugSession, (session) => {
      this.debugSessions.add(session);
      this.recordActivity();
    });
    this.listen(this.vscode.debug?.onDidTerminateDebugSession, (session) => {
      this.debugSessions.delete(session);
      this.recordActivity();
    });

    if (this.vscode.workspace.workspaceFolders?.length) {
      const watcher = this.vscode.workspace.createFileSystemWatcher("**/*");
      this.disposables.push(
        watcher,
        watcher.onDidCreate(() => this.recordActivity()),
        watcher.onDidChange(() => this.recordActivity()),
        watcher.onDidDelete(() => this.recordActivity()),
      );
    }
  }

  listen(event, listener) {
    if (typeof event === "function") {
      this.disposables.push(event(listener));
    }
  }

  trackTerminal(terminal) {
    if (!this.shouldTrackTerminal(terminal)) return;
    this.terminalProcesses.set(terminal, { status: "pending", pid: null });
    Promise.resolve(terminal.processId).then((pid) => {
      if (!this.terminalProcesses.has(terminal)) {
        return;
      }
      this.terminalProcesses.set(terminal, {
        status: Number.isInteger(pid) && pid > 0 ? "ready" : "error",
        pid: Number.isInteger(pid) && pid > 0 ? pid : null,
      });
      this.recordActivity();
    }, () => {
      if (this.terminalProcesses.has(terminal)) {
        this.terminalProcesses.set(terminal, { status: "error", pid: null });
        this.recordActivity();
      }
    });
  }

  recordActivity() {
    this.lastActivityAt = this.now();
    this.activitySequence += 1;
    this.onActivity(this.snapshot());
  }

  snapshot() {
    const terminalProcesses = [...this.terminalProcesses.values()];
    return {
      activitySupported: this.activitySupported,
      active: this.active,
      activitySequence: this.activitySequence,
      lastHumanActivityAt: this.lastActivityAt,
      terminalExecutionCount: this.terminalExecutions.size,
      terminalProcessIds: terminalProcesses
        .filter((record) => record.status === "ready")
        .map((record) => record.pid),
      terminalProcessPendingCount: terminalProcesses.filter((record) => record.status === "pending").length,
      terminalProcessErrorCount: terminalProcesses.filter((record) => record.status === "error").length,
      taskExecutionCount: this.taskExecutions.size,
      debugSessionCount: this.debugSessions.size,
    };
  }

  dispose() {
    for (const disposable of this.disposables.splice(0)) {
      disposable.dispose();
    }
  }
}

module.exports = { HumanActivityMonitor };
