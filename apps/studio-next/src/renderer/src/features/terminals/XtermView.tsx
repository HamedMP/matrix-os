import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import type { MatrixClient } from "@matrix-os/client";
import { useEffect, useRef, useState } from "react";
import { currentBearer, useClient } from "@/platform/client";
import { host } from "@/platform/client";
import { Button, ErrorBanner } from "@matrix-os/studio-ui";
import { useAttachmentGranted } from "./attach-budget";
import { isAppShortcut } from "./keymap";
import { computerBase } from "./events";
import { hardAttachUrl, openHardAttach, type GridSize, type HardConnection } from "./hard-attach";
import { isLocal, localBridge, type LocalStreamHandle } from "./local";
import type { PaneTarget } from "./layout";
import { TERMINAL_FONT, terminalTheme } from "./xterm-theme";
import { chosenXtermTheme, useTerminalAppearance } from "./appearance";
import { linkAfter, registerRetry, retryDelay, useLinks, type PaneLink } from "./links";

/** The pane's colours: the look chosen in Settings › Terminal, else the Figma `term/*` tokens. */
const paneTheme = () => chosenXtermTheme(document.documentElement.dataset.theme === "dark" ? "dark" : "light") ?? terminalTheme();

/**
 * One terminal (xterm.js) streaming a computer terminal through the SDK's
 * `terminal.tab.attach`. It keeps its screen while detached (a cold tab paints its last
 * frame), re-attaches when granted, sends input and soft resizes, and leaves app
 * shortcuts to the window (spec 2706: a focused terminal never swallows them).
 */

export interface PaneTerminal { term: Terminal; search: SearchAddon; focus(): void }
const live = new Map<string, PaneTerminal>();
/** The xterm of a pane, for find, copy and paste. */
export const paneTerminal = (paneId: string): PaneTerminal | undefined => live.get(paneId);

/** Studio/mono-13 row height at the design size. */
const ROW_HEIGHT = 20;

export type LinkState = "idle" | "connecting" | "live" | "observer" | "ended" | "error" | PaneLink;

const clampSize = (cols: number, rows: number) => ({ cols: Math.min(500, Math.max(20, cols)), rows: Math.min(200, Math.max(5, rows)) });

const sameGrid = (a: GridSize | null, b: GridSize | null) => Boolean(a && b && a.cols === b.cols && a.rows === b.rows);

async function attachUrl(client: MatrixClient, target: PaneTarget, size: GridSize, exclusive: boolean): Promise<string> {
  const [base, token] = await Promise.all([computerBase(client, target.computer), currentBearer()]);
  return hardAttachUrl(base, target, size, token, globalThis.location?.href ?? "http://localhost/", exclusive);
}

export function XtermView({ paneId, target, focused, active, fixture, computerOffline = false, onFocus, onState }: {
  paneId: string;
  target: PaneTarget;
  focused: boolean;
  active: boolean;
  /** The computer reads offline in the inventory: a lost link shows the offline card at once. */
  computerOffline?: boolean;
  /** DESIGN FIXTURE: ANSI text to show instead of a live terminal (`?fixture=figma`). */
  fixture?: string;
  onFocus(): void;
  onState?(state: LinkState): void;
}) {
  const client = useClient();
  const box = useRef<HTMLDivElement>(null);
  const termRef = useRef<{ term: Terminal; fit: FitAddon } | null>(null);
  const connection = useRef<HardConnection | null>(null);
  /** The grid this pane last asked its computer for (hard sizing, like Herdr). */
  const requested = useRef<GridSize | null>(null);
  /** This Mac: the herdr-core attachment (sized by this pane, like Herdr). */
  const local = useRef<{ attachId: number; handle: LocalStreamHandle } | null>(null);
  const canonical = useRef<{ cols: number; rows: number } | null>(null);
  const presentRef = useRef<() => void>(() => undefined);
  const granted = useAttachmentGranted(paneId);
  const [state, setState] = useState<LinkState>("idle");
  const [attempt, setAttempt] = useState(0);
  /** "Take over" re-attaches with the exclusive lease; Reconnect does not. */
  const takeOver = useRef(false);
  const onFocusRef = useRef(onFocus);
  onFocusRef.current = onFocus;
  const onStateRef = useRef(onState);
  onStateRef.current = onState;
  useEffect(() => { onStateRef.current?.(state); }, [state]);
  const stateRef = useRef(state);
  stateRef.current = state;
  /** Failed tries since the pane was last live, the pending retry, and when output last arrived. */
  const failures = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastAt = useRef<number | null>(null);
  const offlineRef = useRef(computerOffline);
  offlineRef.current = computerOffline;

  const retryNow = useRef(() => {
    if (retryTimer.current) { clearTimeout(retryTimer.current); retryTimer.current = null; }
    setAttempt((value) => value + 1);
  });
  /** Lost the computer: keep the screen, say so, and try again with backoff (3f.3 / 3f.4). */
  const lost = useRef(() => undefined as void);
  lost.current = () => {
    if (stateRef.current === "ended") return;
    failures.current += 1;
    const link = linkAfter(failures.current, offlineRef.current);
    setState(link);
    useLinks.getState().set(paneId, { link, computer: target.computer, lastAt: lastAt.current });
    if (retryTimer.current) clearTimeout(retryTimer.current);
    retryTimer.current = setTimeout(() => { retryTimer.current = null; setAttempt((value) => value + 1); }, retryDelay(failures.current));
  };
  const linked = () => {
    failures.current = 0;
    useLinks.getState().set(paneId, null);
  };

  // "Retry now", the network coming back and the window regaining focus all try at once.
  useEffect(() => {
    const unregister = registerRetry(paneId, () => retryNow.current());
    const wake = () => { if (failures.current > 0) retryNow.current(); };
    window.addEventListener("online", wake);
    window.addEventListener("focus", wake);
    return () => {
      unregister();
      window.removeEventListener("online", wake);
      window.removeEventListener("focus", wake);
      if (retryTimer.current) clearTimeout(retryTimer.current);
      retryTimer.current = null;
      useLinks.getState().set(paneId, null);
    };
  }, [paneId]);

  // The xterm instance lives as long as the pane.
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const term = new Terminal({
      ...TERMINAL_FONT,
      theme: paneTheme(),
      allowProposedApi: true,
      cursorBlink: false,
      scrollback: 5_000,
      macOptionIsMeta: false,
      drawBoldTextInBrightColors: false,
      fontWeight: "400",
      fontWeightBold: "500",
    });
    const fit = new FitAddon();
    const search = new SearchAddon();
    term.loadAddon(fit);
    term.loadAddon(search);
    term.attachCustomKeyEventHandler((event) => !isAppShortcut(event));
    term.open(element);
    if (host) {
      // GPU rendering in Electron; the DOM renderer is the fallback (and the web page default).
      void import("@xterm/addon-webgl").then(({ WebglAddon }) => {
        try { term.loadAddon(new WebglAddon()); }
        catch (error: unknown) { console.warn("[studio] terminal webgl unavailable", error instanceof Error ? error.name : "unknown"); }
      }).catch((error: unknown) => console.warn("[studio] terminal webgl load failed", error instanceof Error ? error.name : "unknown"));
    }
    // Figma rows are 20px at 13px (Studio/mono-13). Font metrics differ by host, so measure the
    // cell once the font has loaded and set the line height that gives 20px rows.
    let disposed = false;
    const calibrate = () => {
      if (disposed) return;
      const cell = (term as unknown as { _core?: { _renderService?: { dimensions?: { css?: { cell?: { height?: number } } } } } })
        ._core?._renderService?.dimensions?.css?.cell?.height;
      const lineHeight = term.options.lineHeight ?? 1;
      if (!cell || !Number.isFinite(cell) || cell <= 0) return;
      const base = cell / lineHeight;
      const wanted = Math.round((ROW_HEIGHT / base) * 100) / 100;
      if (Math.abs(wanted - lineHeight) > 0.01) term.options.lineHeight = wanted;
    };
    void document.fonts.ready.then(() => requestAnimationFrame(calibrate));
    termRef.current = { term, fit };
    live.set(paneId, { term, search, focus: () => term.focus() });
    const textarea = element.querySelector("textarea");
    const handleFocus = () => onFocusRef.current();
    textarea?.addEventListener("focus", handleFocus);

    // The padding around the grid takes the look's background too, so a chosen look has no token-coloured frame.
    const applyTheme = () => {
      const theme = paneTheme();
      term.options.theme = theme;
      if (element.parentElement) element.parentElement.style.backgroundColor = theme.background ?? "";
    };
    applyTheme();
    const themeObserver = new MutationObserver(applyTheme);
    if (useTerminalAppearance.getState().status === "idle") void useTerminalAppearance.getState().load();
    const appearanceChanged = useTerminalAppearance.subscribe((next, previous) => {
      if (next.doc !== previous.doc || next.themes !== previous.themes) applyTheme();
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });

    // Computer terminals share their workspace's canonical grid (the gateway sizes it; App OS
    // attachments are soft). The pane shows that grid and shrinks the font to fit it, never below 9px.
    // Without a canonical grid (fixtures, before attach) the pane fits its own grid.
    const present = () => {
      if (disposed || !element.offsetParent || element.clientWidth < 40) return;
      // A live computer pane sizes the terminal to itself: measure its grid at the design font
      // and ask for it. The grid on screen still follows the computer's answer (canonical), so a
      // second pane of the same workspace that wins the size shows scaled, never garbled.
      const link = connection.current;
      if (link) {
        if (term.options.fontSize !== TERMINAL_FONT.fontSize) term.options.fontSize = TERMINAL_FONT.fontSize;
        const wanted = fit.proposeDimensions();
        if (wanted && wanted.cols > 0 && wanted.rows > 0) {
          const size = clampSize(wanted.cols, wanted.rows);
          if (!sameGrid(requested.current, size)) {
            requested.current = size;
            link.resize(size);
          }
        }
      }
      const grid = canonical.current;
      if (!grid) {
        try { fit.fit(); }
        catch (error: unknown) { console.warn("[studio] terminal fit failed", error instanceof Error ? error.name : "unknown"); }
        return;
      }
      if (term.cols !== grid.cols || term.rows !== grid.rows) term.resize(grid.cols, grid.rows);
      const style = getComputedStyle(element);
      const width = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const height = element.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      // Cell size at the design font: 13px Geist Mono is about 0.6em wide; rows follow lineHeight.
      const cellWidth = TERMINAL_FONT.fontSize * 0.6;
      const cellHeight = TERMINAL_FONT.fontSize * TERMINAL_FONT.lineHeight * 1.1;
      const scale = Math.min(1, width / (grid.cols * cellWidth), height / (grid.rows * cellHeight));
      const size = Math.max(9, Math.floor(TERMINAL_FONT.fontSize * scale * 2) / 2);
      if (term.options.fontSize !== size) term.options.fontSize = size;
    };
    presentRef.current = present;
    const observer = new ResizeObserver(() => requestAnimationFrame(present));
    observer.observe(element);
    requestAnimationFrame(present);

    const input = term.onData((data) => {
      try {
        if (local.current) local.current.handle.input(data, false);
        else connection.current?.input(data);
      } catch (error: unknown) { console.warn("[studio] terminal input not sent", error instanceof Error ? error.name : "unknown"); }
    });
    const binary = term.onBinary((data) => { local.current?.handle.input(data, true); });
    // This Mac panes own their PTY size: every fit resizes the program's grid.
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const resized = term.onResize(({ cols, rows }) => {
      if (!local.current) return;
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        const current = local.current;
        if (!current) return;
        void localBridge()?.invoke("local-terminal:resize", { attachId: current.attachId, ...clampSize(cols, rows) })
          .catch((error: unknown) => console.warn("[studio] this mac resize failed", error instanceof Error ? error.name : "unknown"));
      }, 40);
    });
    return () => {
      disposed = true;
      input.dispose();
      binary.dispose();
      resized.dispose();
      if (resizeTimer) clearTimeout(resizeTimer);
      observer.disconnect();
      themeObserver.disconnect();
      appearanceChanged();
      textarea?.removeEventListener("focus", handleFocus);
      live.delete(paneId);
      termRef.current = null;
      term.dispose();
    };
  }, [paneId]);

  // DESIGN FIXTURE: static Figma content.
  useEffect(() => {
    const current = termRef.current;
    if (!current || fixture === undefined) return;
    current.term.reset();
    current.term.write(fixture);
  }, [fixture]);

  // This Mac: attach through the app's herdr-core, sized by this pane.
  useEffect(() => {
    const current = termRef.current;
    if (!current || fixture !== undefined || !granted || !isLocal(target)) return;
    const bridge = localBridge();
    if (!bridge) { setState("error"); return; }
    let cancelled = false;
    let attachId: number | null = null;
    setState("connecting");
    try { current.fit.fit(); }
    catch (error: unknown) { console.warn("[studio] terminal fit failed", error instanceof Error ? error.name : "unknown"); }
    bridge.invoke("local-terminal:attach", { id: target.tabId, ...clampSize(current.term.cols, current.term.rows) }).then((reply) => {
      if (!reply.ok || reply.attachId === undefined) { if (!cancelled) setState("error"); return; }
      attachId = reply.attachId;
      if (cancelled) { void bridge.invoke("local-terminal:detach", { attachId }); return; }
      current.term.reset();
      const handle = bridge.stream(reply.attachId, {
        output: (data) => { current.term.write(data, () => handle?.ack(1)); },
        closed: () => { if (!cancelled) setState("ended"); },
      });
      if (!handle) { setState("error"); return; }
      local.current = { attachId: reply.attachId, handle };
      handle.focus(document.hasFocus());
      setState("live");
    }).catch((error: unknown) => {
      if (cancelled) return;
      console.warn("[studio] this mac attach failed", error instanceof Error ? error.name : "unknown");
      setState("error");
    });
    return () => {
      cancelled = true;
      local.current?.handle.close();
      local.current = null;
      if (attachId !== null) void bridge.invoke("local-terminal:detach", { attachId }).catch((error: unknown) => console.warn("[studio] this mac detach failed", error instanceof Error ? error.name : "unknown"));
      setState((previous) => (previous === "ended" ? previous : "idle"));
    };
  }, [target.computer, target.workspaceId, target.tabId, granted, fixture, attempt]);

  // Live attachment while granted: a sized writer on the computer's `/ws/terminal/tab`.
  useEffect(() => {
    const current = termRef.current;
    if (!current || fixture !== undefined || !granted || isLocal(target)) return;
    let cancelled = false;
    let opened: HardConnection | null = null;
    setState("connecting");
    if (current.term.options.fontSize !== TERMINAL_FONT.fontSize) current.term.options.fontSize = TERMINAL_FONT.fontSize;
    const proposed = current.fit.proposeDimensions();
    const size = proposed && proposed.cols > 0 ? clampSize(proposed.cols, proposed.rows) : clampSize(current.term.cols, current.term.rows);
    requested.current = size;
    const exclusive = takeOver.current;
    takeOver.current = false;
    attachUrl(client, target, size, exclusive).then((url) => {
      if (cancelled) throw new Error("cancelled");
      return openHardAttach({
        url,
        target,
        onEvent(event) {
          if (cancelled) return;
          if ("canonicalSize" in event) {
            canonical.current = event.canonicalSize;
            presentRef.current();
          }
          switch (event.type) {
            case "attached":
              // An attachment starts as an observer and becomes the writer at once; only a revoked lease shows.
              linked();
              if (event.ownership !== "observer") setState("live");
              break;
            case "snapshot":
              lastAt.current = Date.now();
              current.term.reset();
              current.term.write(event.ansi);
              break;
            case "output":
              lastAt.current = Date.now();
              current.term.write(event.data);
              break;
            case "lease-revoked":
              setState("observer");
              break;
            case "exit":
              setState("ended");
              current.term.write(`\r\n\x1b[2m[ended${event.exitCode != null ? ` · exit ${event.exitCode}` : ""}]\x1b[0m\r\n`);
              break;
            case "error":
              // Typing while another window holds the lease is refused, not fatal.
              if (event.code === "read_only") setState("observer");
              break;
            default:
              break;
          }
        },
        onClose(reason) {
          if (cancelled) return;
          connection.current = null;
          if (reason === "closed") setState((previous) => (previous === "ended" ? previous : "idle"));
          else lost.current();
        },
      });
    }).then((conn) => {
      if (cancelled) { conn.close(); return; }
      opened = conn;
      connection.current = conn;
      setState((previous) => (previous === "connecting" ? "live" : previous));
      // The box may have changed while connecting.
      presentRef.current();
    }).catch((error: unknown) => {
      if (cancelled) return;
      console.warn("[studio] terminal attach failed", error instanceof Error ? error.message : "unknown");
      lost.current();
    });
    return () => {
      cancelled = true;
      opened?.close();
      if (connection.current === opened) connection.current = null;
      requested.current = null;
      setState((previous) => (previous === "ended" ? previous : "idle"));
    };
  }, [client, target.computer, target.workspaceId, target.tabId, granted, fixture, attempt]);

  // Keyboard goes to the focused pane of the visible tab.
  useEffect(() => {
    if (focused && active) termRef.current?.term.focus();
  }, [focused, active]);

  return (
    // Focusing xterm's hidden textarea scrolls the nearest clipped box; keep every box pinned.
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-term-bg" onScroll={(event) => { event.currentTarget.scrollTop = 0; }}>
      {state === "error" ? (
        <div className="absolute inset-x-3 top-2 z-10">
          <ErrorBanner message="Lost the connection to this terminal." action={<Button size="sm" variant="outline" onClick={() => setAttempt((value) => value + 1)}>Reconnect</Button>} />
        </div>
      ) : null}
      {state === "observer" ? (
        <div className="absolute top-2 right-3 z-10 flex items-center gap-2 rounded-md border border-border-default bg-surface-raised py-1 pr-1 pl-2.5 shadow-[var(--shadow-card)]">
          <span className="type-small text-text-muted">Typing from another window</span>
          <Button size="sm" variant="ghost" onClick={() => { takeOver.current = true; setAttempt((value) => value + 1); }}>Take over</Button>
        </div>
      ) : null}
      <div ref={box} className="studio-xterm min-h-0 flex-1 overflow-hidden px-[14px] py-[10px]" onMouseDown={() => onFocusRef.current()} onScroll={(event) => { event.currentTarget.scrollTop = 0; }} />
    </div>
  );
}
