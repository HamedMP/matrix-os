import { FitAddon } from "@xterm/addon-fit";
import type { IMarker, Terminal } from "@xterm/xterm";
import type { TerminalConnection } from "@mos/client";

export class TerminalFit {
  private readonly addon = new FitAddon();
  private readonly observer: ResizeObserver;
  private marker: IMarker | undefined;
  private timer = 0;
  private disposed = false;
  private ready: (() => void) | undefined;
  private sent: { cols: number; rows: number } | undefined;
  private connection: TerminalConnection | undefined;

  constructor(
    private readonly term: Terminal,
    private readonly element: HTMLElement,
  ) {
    term.loadAddon(this.addon);
    term.parser.registerOscHandler(133, (data) => {
      const mark = data.split(";", 1)[0];
      if (mark === "A" || mark === "C" || mark === "D") {
        this.marker?.dispose();
        this.marker = mark === "A" && term.buffer.active.type === "normal" ? term.registerMarker(0) : undefined;
      }
      return true;
    });
    term.onData((data) => {
      if (data.includes("\r")) this.marker?.dispose();
    });
    this.observer = new ResizeObserver(() => this.schedule());
    this.observer.observe(element);
  }

  async settle() {
    await document.fonts.ready;
    if (this.disposed) return;
    await new Promise<void>((resolve) => {
      this.ready?.();
      this.ready = resolve;
      this.schedule();
    });
  }

  disconnected() {
    this.connection = undefined;
    this.marker?.dispose();
  }

  attaching() {
    this.marker?.dispose();
    this.sent = { cols: this.term.cols, rows: this.term.rows };
    this.connection = undefined;
  }

  attached(connection: TerminalConnection) {
    this.connection = connection;
    this.schedule();
  }

  follow(cols: number, rows: number) {
    if (!this.connection || (this.sent?.cols === cols && this.sent.rows === rows)) return;
    window.clearTimeout(this.timer);
    this.sent = { cols, rows };
    this.marker?.dispose();
    if (this.term.cols !== cols || this.term.rows !== rows) this.term.resize(cols, rows);
  }

  reclaim() {
    if (this.connection) this.apply();
  }

  schedule() {
    window.clearTimeout(this.timer);
    if (this.disposed) return;
    this.timer = window.setTimeout(() => this.apply(), this.ready ? 50 : 140);
  }

  private apply() {
    if (this.disposed || !this.element.clientWidth || !this.element.clientHeight) return;
    if (this.element.closest("[data-resizing]")) return this.schedule();
    const dims = this.addon.proposeDimensions();
    if (!dims) return this.schedule();
    const cols = Math.min(1000, dims.cols);
    const rows = Math.min(500, dims.rows);
    const resize = () => {
      if (this.disposed) return;
      if (this.term.cols !== cols || this.term.rows !== rows) this.term.resize(cols, rows);
      if (this.connection && (this.sent?.cols !== cols || this.sent.rows !== rows)) {
        this.connection.resize(cols, rows);
        this.sent = { cols, rows };
      }
      this.ready?.();
      this.ready = undefined;
    };
    const buffer = this.term.buffer.active;
    const line = (this.marker?.line ?? -1) - buffer.baseY;
    if (
      this.connection &&
      this.sent?.cols !== cols &&
      buffer.type === "normal" &&
      line >= 0 &&
      line <= buffer.cursorY
    ) {
      this.term.write(`\x1b[${line + 1};1H\x1b[J`, resize);
    } else resize();
  }

  dispose() {
    this.disposed = true;
    this.observer.disconnect();
    this.ready?.();
    window.clearTimeout(this.timer);
  }
}
