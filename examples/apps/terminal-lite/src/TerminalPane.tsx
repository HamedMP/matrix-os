import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { useEffect, useRef, useState } from "react";
import { ATTACH_ERROR_COPY, CLOSE_COPY, ERROR_COPY, PASTE_TOO_LARGE } from "./copy";
import type { GridSize, MatrixTerminal, TerminalRef } from "./matrix-os";
import { createSession, type Session, type SessionState } from "./session";
import { readTheme, watchTheme } from "./theme";

const RESIZE_DELAY_MS = 100;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** What to tell the owner, and what they can do about it. */
function statusOf(state: SessionState): { text: string; action?: string; problem?: boolean } {
  switch (state.status) {
    case "connecting": return { text: "Opening. Matrix may ask for your approval." };
    case "open":
      if (state.role === "observer") return { text: "Another window is typing in this terminal. You are watching.", action: "Take over" };
      if (state.notice === "paste_too_large") return { text: PASTE_TOO_LARGE, problem: true };
      return state.notice ? { text: ERROR_COPY[state.notice], problem: true } : { text: "You are typing in this terminal." };
    case "refused": return {
      text: ATTACH_ERROR_COPY[state.code], problem: true,
      // Asking again cannot change these answers.
      ...(["conflict", "undeclared", "denied", "not_found"].includes(state.code) ? {} : { action: "Try again" }),
    };
    case "closed": {
      const exit = state.reason === "ended" && typeof state.exitCode === "number" ? ` Exit code ${state.exitCode}.` : "";
      return {
        text: CLOSE_COPY[state.reason] + exit, problem: state.reason !== "ended" && state.reason !== "closed",
        ...(["ended", "conflict", "denied"].includes(state.reason) ? {} : { action: "Reconnect" }),
      };
    }
  }
}

/** One terminal tab. The parent gives it a key per tab, so it never shows two. */
export function TerminalPane({ terminal, terminalRef, name, onLeave }: {
  terminal: MatrixTerminal;
  terminalRef: TerminalRef;
  name: string;
  onLeave(): void;
}) {
  const { workspaceId, tabId } = terminalRef;
  const screen = useRef<HTMLDivElement>(null);
  const emulator = useRef<Terminal | null>(null);
  const session = useRef<Session | null>(null);
  const [state, setState] = useState<SessionState>({ status: "connecting" });

  useEffect(() => {
    const host = screen.current;
    if (!host) return;
    const xterm = new Terminal({
      fontFamily: getComputedStyle(host).fontFamily, fontSize: 14, scrollback: 5_000, disableStdin: true,
      // Output is untrusted, so it must not be able to open pages.
      linkHandler: { activate() {} },
    });
    const fit = new FitAddon();
    xterm.loadAddon(fit);
    xterm.open(host);
    const paint = () => { xterm.options.theme = readTheme(host); };
    paint();
    // A wish: programs draw for the grid the gateway answers with, so only that resizes the emulator.
    const size = (): GridSize => {
      const proposed = fit.proposeDimensions();
      return { cols: clamp(proposed?.cols || 80, 20, 500), rows: clamp(proposed?.rows || 24, 5, 200) };
    };
    const current = createSession({
      terminal, ref: { workspaceId, tabId }, size, onState: setState,
      screen: { write: (data) => { xterm.write(data); }, resize: ({ cols, rows }) => { xterm.resize(cols, rows); } },
    });
    emulator.current = xterm;
    session.current = current;

    // Tab belongs to the terminal, so the keyboard needs another way out.
    xterm.attachCustomKeyEventHandler((event) => {
      if (!event.ctrlKey || !event.shiftKey || event.code !== "KeyL") return true;
      event.preventDefault();
      if (event.type === "keydown") document.querySelector<HTMLElement>("[data-back]")?.focus();
      return false;
    });
    xterm.onData((data) => { current.input(data); });
    xterm.onBinary((data) => { current.binary(data); });

    let timer: ReturnType<typeof setTimeout> | undefined;
    let sent = "";
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const next = size();
        const key = `${next.cols}x${next.rows}`;
        if (key !== sent) current.resize(next);
        sent = key;
      }, RESIZE_DELAY_MS);
    });
    observer.observe(host);
    const stopWatching = watchTheme(paint);
    void current.connect();
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      stopWatching();
      current.dispose();
      xterm.dispose();
      emulator.current = null;
      session.current = null;
    };
  }, [terminal, workspaceId, tabId]);

  const writer = state.status === "open" && state.role === "writer";
  useEffect(() => {
    const xterm = emulator.current;
    if (!xterm) return;
    xterm.options.disableStdin = !writer;
    if (writer) xterm.focus();
  }, [writer]);

  const { text, action, problem } = statusOf(state);
  return (
    <section className="pane" aria-label={`Terminal ${name}`}>
      <header className="pane-head">
        <button type="button" data-back className="button" onClick={onLeave}>Close</button>
        <h2>{name}</h2>
        <span className="hint">Ctrl+Shift+L leaves the terminal</span>
      </header>
      <div className="status" data-problem={problem || undefined}>
        <p role={problem ? "alert" : "status"}>{text}</p>
        {action && <button type="button" className="button primary" onClick={() => { void session.current?.connect(); }}>{action}</button>}
      </div>
      <div ref={screen} className="screen" />
    </section>
  );
}
