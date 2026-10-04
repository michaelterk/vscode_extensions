"use strict";

const DING_GAP_MS = 220;
const MILESTONE_DINGS = new Map([
  [15 * 60, 2],
  [5 * 60, 2],
  [60, 2],
]);

function dingCountAt(remainingSeconds) {
  if (MILESTONE_DINGS.has(remainingSeconds)) {
    return MILESTONE_DINGS.get(remainingSeconds);
  }
  if (remainingSeconds >= 1 && remainingSeconds <= 10) {
    return 1;
  }
  if (remainingSeconds >= 15 && remainingSeconds <= 30 && remainingSeconds % 5 === 0) {
    return 1;
  }
  return 0;
}

class ShutdownAlarm {
  constructor({
    vscode,
    presenter,
    output,
    delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
  }) {
    this.vscode = vscode;
    this.presenter = presenter;
    this.output = output;
    this.delay = delay;
    this.writeEmitter = null;
    this.terminal = null;
    this.timelineKey = null;
    this.lastSecond = null;
    this.playQueue = Promise.resolve();
    this.disposed = false;
  }

  start() {
    if (this.terminal || this.disposed) return;
    this.writeEmitter = new this.vscode.EventEmitter();
    this.terminal = this.vscode.window.createTerminal({
      name: "VM Shutdown Alarm",
      hideFromUser: true,
      pty: {
        onDidWrite: this.writeEmitter.event,
        open() {},
        close() {},
      },
    });
  }

  ownsTerminal(terminal) {
    return terminal === this.terminal;
  }

  updateCountdown(timelineKey, remainingMs, { announceCurrent = false } = {}) {
    const currentSecond = Math.max(0, Math.ceil(remainingMs / 1_000));
    if (timelineKey !== this.timelineKey) {
      this.timelineKey = timelineKey;
      this.lastSecond = currentSecond;
      const count = announceCurrent ? dingCountAt(currentSecond) : 0;
      return count ? this.play(count) : this.playQueue;
    }
    if (this.lastSecond === null || currentSecond >= this.lastSecond) {
      this.lastSecond = currentSecond;
      return this.playQueue;
    }
    for (let second = this.lastSecond - 1; second >= currentSecond; second -= 1) {
      const count = dingCountAt(second);
      if (count) this.play(count);
    }
    this.lastSecond = currentSecond;
    return this.playQueue;
  }

  clearCountdown() {
    this.timelineKey = null;
    this.lastSecond = null;
  }

  play(count = 1) {
    this.playQueue = this.playQueue
      .then(() => this.emitDings(count))
      .catch((error) => {
        this.output.appendLine(`Shutdown alarm could not be played: ${error.message}`);
      });
    return this.playQueue;
  }

  playFinal() {
    return this.play(3);
  }

  async emitDings(count) {
    for (let index = 0; index < count && !this.disposed; index += 1) {
      this.writeEmitter?.fire("\x07");
      this.presenter.flashAlarm();
      await this.delay(DING_GAP_MS);
    }
  }

  dispose() {
    this.disposed = true;
    this.terminal?.dispose();
    this.writeEmitter?.dispose();
    this.terminal = null;
    this.writeEmitter = null;
  }
}

module.exports = { ShutdownAlarm, dingCountAt };
