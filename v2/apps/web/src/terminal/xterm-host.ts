import "@xterm/xterm/css/xterm.css";

import { TerminalsError } from "@mos/client";
import type { NewTerminal, TerminalConnection, TerminalsPort } from "@mos/client";
import type { SessionId, TerminalEnd } from "@mos/contracts";
import { TerminalFit } from "./fit";
import { freshScreen } from "./startup";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { terminalLinks, activateLink } from "./links";
import { Terminal } from "@xterm/xterm";

import { editScrollback } from "./edit-scrollback";
import { terminalGraphics } from "./graphics";
import { terminalKeyboard } from "./keyboard";
import { terminalClipboard } from "./clipboard";
import { receiveImages, quotePath } from "./paste";
import { enableAcceleration, followTitle, echoFrames, initialHistory, terminalWriter } from "./render";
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
  readonly onFile: (editor: NonNullable<NewTerminal["editor"]>) => void;
  readonly onState: (state: PaneState) => void;
  readonly onBell: () => void;
  readonly onTitle: (title: string) => void;
  readonly onCwd: (cwd: string) => void;
  readonly isAppShortcut: (event: KeyboardEvent) => boolean;
};

// Older links and mirrored sessions use the bounded numeric history field.
const replayLines = 10_000;
const reconnectMs = 1000;

const cwdOf = (data: string) => {
  try {
    const url = new URL(data);
    return url.protocol === "file:" ? decodeURIComponent(url.pathname) : null;
  } catch (error) {
    if (error instanceof TypeError || error instanceof URIError) return null;
    throw error;
  }
};

export class XtermHost {
  private readonly term: Terminal;
  private readonly fit: TerminalFit;
  private readonly graphics: ReturnType<typeof terminalGraphics>;
  private readonly resetKeyboard: () => boolean;
  private connection: TerminalConnection | null = null;
  private sessionId: SessionId | null = null;
  private disposed = false;
  private retryTimer = 0;

  private retryStart: (() => void) | null = null;
  private readonly cleanups: (() => void)[] = [];

  constructor(
    private readonly element: HTMLElement,
    private readonly terminals: TerminalsPort,
    private look: TerminalLook,
    private readonly events: HostEvents,
  ) {
    const open = (target: URL | NonNullable<NewTerminal["editor"]>) => {
      if (target instanceof URL) this.connection?.browse?.(target.href);
      else events.onFile(target);
    };
    this.term = new Terminal({
      linkHandler: { activate: activateLink(open), allowNonHttpProtocols: true },
      allowProposedApi: true,
      cursorBlink: false,
      fontFamily: fontStacks[terminalFont().family],
      fontSize: terminalFont().size,
      lineHeight: 1.25,
      scrollback: initialHistory,
      macOptionIsMeta: true,
      theme: xtermTheme(look),
    });

    this.term.loadAddon(new Unicode11Addon());
    this.term.unicode.activeVersion = "11";
    const links = terminalLinks(this.term, open);
    this.cleanups.push(() => links.dispose());
    this.resetKeyboard = terminalKeyboard(this.term, events.isAppShortcut);
    this.term.open(element);
    this.graphics = terminalGraphics(this.term, (data) => this.connection?.write(data));
    this.cleanups.push(this.graphics.dispose);
    this.cleanups.push(
      editScrollback(this.term, terminals, () => this.sessionId, events.onFile),
      terminalClipboard(
        this.term,
        () => terminals.status().computerId,
        (text) => this.connection?.copy?.(text),
      ),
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
    this.fit = new TerminalFit(this.term, element);
    const disposables = [
      this.term.onData((data) => this.connection?.write(data)),
      this.term.onBinary((data) => this.connection?.write(Uint8Array.from(data, (byte) => byte.charCodeAt(0)))),
      this.term.onBell(events.onBell),
      echoFrames(this.term),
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
    const onFocus = () => {
      this.fit.reclaim();
      this.connection?.focus(true);
    };
    const onBlur = () => this.connection?.focus(false);
    element.addEventListener("focusin", onFocus);
    element.addEventListener("focusout", onBlur);
    this.cleanups.push(() => {
      element.removeEventListener("focusin", onFocus);
      element.removeEventListener("focusout", onBlur);
    });
    this.cleanups.push(
      terminals.subscribe(() => {
        const size = terminals.facts().find((item) => item.sessionId === this.sessionId)?.size;
        if (size) this.fit.follow(size.cols, size.rows);
        this.onLinkChange();
      }),
    );
  }

  async start(cwd: string | null, begin: (input: NewTerminal) => Promise<SessionId>) {
    if (this.terminals.availability === "needs-desktop") return this.events.onState({ kind: "needs-desktop" });
    this.events.onState({ kind: "starting" });
    this.retryStart = null;
    try {
      await this.fit.settle();
      if (this.disposed) return;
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
      if (error instanceof TerminalsError && error.reason === "rejected") {
        this.events.onState({ kind: "ended", end: { reason: "lost", exitCode: null } });
        return;
      }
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
    this.fit.disconnected();
    void this.fit.settle().then(() => {
      if (!this.disposed && this.sessionId === sessionId && !this.connection) this.connect(sessionId);
    });
  }

  private connect(sessionId: SessionId) {
    this.fit.attaching();
    this.term.reset();
    this.resetKeyboard();
    const startup = freshScreen();
    const graphics = this.graphics.connect();
    const write = terminalWriter(this.term);
    const connection = this.terminals.attach(
      {
        sessionId,
        cols: this.term.cols,
        rows: this.term.rows,
        history: replayLines,
        ...(sessionId.startsWith("ses_live-") ? {} : { fullHistory: true }),
        display: this.facts(),
      },
      {
        onResize: (cols, rows) => this.fit.follow(cols, rows),
        onAttached: () => {
          this.fit.attached(connection);
          this.events.onState({ kind: "live" });
        },
        onData: (bytes, done) => write(graphics(startup(bytes, this.term.rows)), done),
        onEnd: (end) => {
          this.connection = null;
          this.fit.disconnected();
          this.sessionId = null;
          this.events.onState({ kind: "ended", end });
        },
        onFailed: (reason) => {
          this.connection = null;
          this.fit.disconnected();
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
    this.fit.schedule();
    this.connection?.facts(this.facts());
  }

  terminal() {
    return this.term;
  }

  focus() {
    this.term.focus();
  }

  dispose() {
    this.disposed = true;
    window.clearTimeout(this.retryTimer);
    this.fit.dispose();
    this.connection?.detach();
    this.connection = null;
    this.fit.disconnected();
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    this.term.dispose();
  }

  facts() {
    const width = this.element.clientWidth / Math.max(1, this.term.cols);
    const height = this.element.clientHeight / Math.max(1, this.term.rows);
    return displayFacts(this.look, [width, height]);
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
