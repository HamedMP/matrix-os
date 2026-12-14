import "@xterm/xterm/css/xterm.css";

import type { NewTerminal, TerminalConnection, TerminalsPort } from "@mos/client";
import type { SessionId, TerminalEnd } from "@mos/contracts";
import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal } from "@xterm/xterm";

import { receiveImages, quotePath } from "./paste";
import { enableAcceleration, followTitle } from "./render";
import { fontStacks, terminalFont, type TerminalFont } from "./font";
import { displayFacts, xtermTheme, type TerminalLook } from "./looks";

export type PaneState =
  | { readonly kind: "starting" }
  | { readonly kind: "live" }
  | { readonly kind: "reconnecting" }
  | { readonly kind: "ended"; readonly end: TerminalEnd }
  | { readonly kind: "unavailable" }
  | { readonly kind: "needs-desktop" };

type HostEvents = {
  readonly onState: (state: PaneState) => void;
  readonly onTitle: (title: string) => void;
  readonly onCwd: (cwd: string) => void;
  readonly isAppShortcut: (event: KeyboardEvent) => boolean;
};

const historyLines = 10_000;
const reconnectMs = 1000;
const resizeSettleMs = 160;

const cwdOf = (data: string) => {
  try {
    const url = new URL(data);
    return url.protocol === "file:" ? decodeURIComponent(url.pathname) : null;
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
};

export class XtermHost {
  private readonly term: Terminal;
  private readonly fit = new FitAddon();
  private connection: TerminalConnection | null = null;
  private sessionId: SessionId | null = null;
  private disposed = false;
  private retryTimer = 0;
  private resizeTimer = 0;
  private frame = 0;
  private retryStart: (() => void) | null = null;
  private readonly cleanups: (() => void)[] = [];

  constructor(
    private readonly element: HTMLElement,
    private readonly terminals: TerminalsPort,
    private look: TerminalLook,
    private readonly events: HostEvents,
  ) {
    this.term = new Terminal({
      allowProposedApi: true,
      cursorBlink: false,
      fontFamily: fontStacks[terminalFont().family],
      fontSize: terminalFont().size,
      lineHeight: 1.25,
      scrollback: historyLines,
      macOptionIsMeta: true,
      theme: xtermTheme(look),
    });
    this.term.loadAddon(this.fit);
    this.term.loadAddon(new Unicode11Addon());
    this.term.unicode.activeVersion = "11";
    this.term.loadAddon(new WebLinksAddon((_event, uri) => window.open(uri, "_blank", "noopener")));
    this.term.attachCustomKeyEventHandler((event) => !events.isAppShortcut(event));
    this.term.open(element);
    this.cleanups.push(
      receiveImages(element, async (file) => {
        const { connection, sessionId } = this;
        if (!connection || !sessionId) throw new Error("Terminal disconnected");
        this.term.focus();
        const path = await terminals.saveImage(sessionId, file);
        if (this.connection !== connection || this.sessionId !== sessionId) throw new Error("Terminal changed");
        this.term.paste(quotePath(path));
      }),
    );
    enableAcceleration(this.term);
    this.fit.fit();
    const disposables = [
      this.term.onData((data) => this.connection?.write(data)),
      this.term.onBinary((data) => this.connection?.write(data)),
      followTitle(this.term, events.onTitle),
      this.term.parser.registerOscHandler(7, (data) => {
        const cwd = cwdOf(data);
        if (cwd) events.onCwd(cwd.slice(0, 4096));
        return true;
      }),
    ];
    this.cleanups.push(() => {
      for (const disposable of disposables) disposable.dispose();
    });
    const observer = new ResizeObserver(() => this.scheduleFit());
    observer.observe(element);
    this.cleanups.push(() => observer.disconnect());
    const onFocus = () => this.connection?.focus(true);
    const onBlur = () => this.connection?.focus(false);
    element.addEventListener("focusin", onFocus);
    element.addEventListener("focusout", onBlur);
    this.cleanups.push(() => {
      element.removeEventListener("focusin", onFocus);
      element.removeEventListener("focusout", onBlur);
    });
    this.cleanups.push(terminals.subscribe(() => this.onLinkChange()));
  }

  async start(cwd: string | null, begin: (input: NewTerminal) => Promise<SessionId>) {
    if (this.terminals.availability === "needs-desktop") return this.events.onState({ kind: "needs-desktop" });
    this.events.onState({ kind: "starting" });
    this.retryStart = null;
    try {
      const sessionId = await begin({
        cwd,
        cols: this.term.cols,
        rows: this.term.rows,
        display: this.facts(),
      });
      if (!this.disposed) this.attach(sessionId);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      if (this.disposed) return;
      this.retryStart = () => void this.start(cwd, begin);
      this.events.onState({ kind: this.terminals.status().state === "unavailable" ? "unavailable" : "reconnecting" });
      this.scheduleReconnect();
    }
  }

  attach(sessionId: SessionId) {
    this.sessionId = sessionId;
    if (this.terminals.availability === "needs-desktop") return this.events.onState({ kind: "needs-desktop" });
    this.connection?.detach();
    this.connection = null;
    void this.settle().then(() => {
      if (!this.disposed && this.sessionId === sessionId && !this.connection) this.connect(sessionId);
    });
  }

  private async settle() {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(resolve));
    if (this.disposed || this.element.clientWidth === 0 || this.element.clientHeight === 0) return;
    this.fit.fit();
  }

  private connect(sessionId: SessionId) {
    this.term.reset();
    const connection = this.terminals.attach(
      { sessionId, cols: this.term.cols, rows: this.term.rows, history: historyLines, display: this.facts() },
      {
        onAttached: () => this.events.onState({ kind: "live" }),
        onData: (bytes, done) => this.term.write(bytes, done),
        onEnd: (end) => {
          this.connection = null;
          this.sessionId = null;
          this.events.onState({ kind: "ended", end });
        },
        onFailed: (reason) => {
          this.connection = null;
          if (reason === "not-found") {
            this.sessionId = null;
            return this.events.onState({ kind: "ended", end: { reason: "lost", exitCode: null } });
          }
          this.events.onState({
            kind: this.terminals.status().state === "unavailable" ? "unavailable" : "reconnecting",
          });
          this.scheduleReconnect();
        },
      },
    );
    this.connection = connection;
  }

  setLook(look: TerminalLook) {
    this.look = look;
    this.term.options.theme = xtermTheme(look);
    this.connection?.facts(this.facts());
  }

  setFont(font: TerminalFont) {
    const family = fontStacks[font.family];
    if (this.term.options.fontFamily === family && this.term.options.fontSize === font.size) return;
    this.term.options.fontFamily = family;
    this.term.options.fontSize = font.size;
    this.scheduleFit();
    this.connection?.facts(this.facts());
  }

  focus() {
    this.term.focus();
  }

  dispose() {
    this.disposed = true;
    window.clearTimeout(this.retryTimer);
    window.clearTimeout(this.resizeTimer);
    cancelAnimationFrame(this.frame);
    this.connection?.detach();
    this.connection = null;
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    this.term.dispose();
  }

  private facts() {
    const width = this.element.clientWidth / Math.max(1, this.term.cols);
    const height = this.element.clientHeight / Math.max(1, this.term.rows);
    return displayFacts(this.look, [width, height]);
  }

  private scheduleFit() {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => {
      if (this.disposed || this.element.clientWidth === 0 || this.element.clientHeight === 0) return;
      const { cols, rows } = this.term;
      this.fit.fit();
      if (this.term.cols !== cols || this.term.rows !== rows) this.scheduleResize();
    });
  }

  private scheduleResize() {
    window.clearTimeout(this.resizeTimer);
    this.resizeTimer = window.setTimeout(() => {
      if (this.disposed) return;
      if (this.element.closest("[data-resizing]")) return this.scheduleResize();
      this.connection?.resize(this.term.cols, this.term.rows);
    }, resizeSettleMs);
  }

  private scheduleReconnect() {
    window.clearTimeout(this.retryTimer);
    this.retryTimer = window.setTimeout(() => this.onLinkChange(), reconnectMs);
  }

  private onLinkChange() {
    if (this.disposed || this.connection || this.terminals.status().state !== "ready") return;
    if (this.sessionId) return this.attach(this.sessionId);
    const retry = this.retryStart;
    this.retryStart = null;
    retry?.();
  }
}
