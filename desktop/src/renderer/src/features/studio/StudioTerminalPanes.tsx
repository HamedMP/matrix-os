// Herdr panes in a Studio terminal tab (spec 2706 "Panes", Figma 3b.1): ⌘D / ⌘⇧D split the focused
// terminal with a new one on the same computer, laid out as client-side panes (Matrix splits are views, not
// Zellij panes). Closing a pane hides it; its terminal keeps running and stays in the sidebar.
import { useCallback, useContext, useEffect, useEffectEvent, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import {
  closePane, focusPane, leaves, MAX_PANES_PER_TAB, paneRects, resizeFocusedPane, resizeSplit, singlePaneTab, splitFrames, splitPane, toggleZoom,
  type PaneLeaf, type PaneRect, type PaneTab, type SplitFrame,
} from "@matrix-os/ui/terminal-pane-tree";
import type { TerminalPaneAction } from "@matrix-os/contracts";
import { HERDR_TERMINAL_WORKSPACE_ID } from "@matrix-os/contracts/herdr-terminals";
import { ContextMenu, openSettings, presencePaneAction, STUDIO_SPLIT_FOCUSED_PANE, StudioPaneHeader, studioPaneThemeChoices, studioPaneXtermTheme, terminalPaneMenuSections } from "@matrix-os/ui/studio";
import { EndTerminalConfirm } from "./EndTerminalDialog";
import { StudioPaneDescribeContext } from "./studio-pane-context";
import { useDesktopFlagLookup } from "./use-desktop-studio-flags";
import TerminalView from "../terminal/TerminalView";
import { StudioDesktopTerminalSharing } from "../terminal/DesktopTerminalSharing";
import { createPaneAttachManager } from "../terminal/terminal-runtime";
import type { AttachManager } from "../terminal/attach-manager";
import { createComputerTab } from "../terminal-window/computer-terminals";
import { localSessionName } from "../terminal-window/use-local-terminals";
import { LOCAL_TERMINAL_SESSION_PREFIX } from "../../../../shared/local-terminals";
import { invoke } from "../../lib/operator";
import {
  adoptStudioSession, captureRuntimeGeneration, createStudioSession, findStudioSession, isCurrentRuntimeGeneration, studioApi,
  studioTerminalNames, useStudioPaneThemeInputs, useStudioPaneTrees,
} from "../../lib/studio-terminal-host";

const GAP_PX = 8;
const EDGE_PX = GAP_PX / 2;
const NOTICE_MS = 5_000;
const MAX_FOLDER_LENGTH = 256;
const FULL: PaneRect = { x: 0, y: 0, width: 1, height: 1 };
const newId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 16);

type Notice = "split-limit" | "split-failed" | null;

const NOTICE_TEXT: Record<Exclude<Notice, null>, string> = {
  "split-limit": `This tab has ${MAX_PANES_PER_TAB} panes, the most it can hold. Close one to split again.`,
  "split-failed": "Couldn't start a terminal for the new pane. Try again.",
};

/**
 * Starts a terminal beside `sessionName` on the same computer: This computer or the SSH machine for a local
 * terminal, otherwise this window's Matrix computer (in the same workspace and folder when known).
 * Returns its session name, or null when it could not start.
 */
export async function startTerminalBeside(sessionName: string): Promise<string | null> {
  if (sessionName.startsWith(LOCAL_TERMINAL_SESSION_PREFIX)) {
    const id = sessionName.slice(LOCAL_TERMINAL_SESSION_PREFIX.length);
    const separator = id.indexOf("/");
    const machine = separator > 0 ? id.slice(0, separator) : undefined;
    try {
      const result = await invoke("local-terminal:create", { cols: 100, rows: 30, ...(machine ? { machine } : {}) });
      return result.status === "ready" ? localSessionName(result.id) : null;
    } catch (error: unknown) {
      console.warn("[studio] pane terminal failed:", error instanceof Error ? error.name : "UnknownError");
      return null;
    }
  }
  const api = studioApi();
  if (!api) return null;
  const generation = captureRuntimeGeneration();
  const source = findStudioSession(sessionName);
  try {
    // Herdr's workspace is herdr-core's, and a folder the list had to shorten is not guessed at.
    if (source?.cwd && source.workspaceId !== HERDR_TERMINAL_WORKSPACE_ID && source.cwd.length < MAX_FOLDER_LENGTH) {
      const name = await createComputerTab(api, { workspaceId: source.workspaceId, cwd: source.cwd }, studioTerminalNames());
      // A computer switch meanwhile: the terminal belongs to the previous computer's list.
      if (!isCurrentRuntimeGeneration(generation)) return null;
      adoptStudioSession(name);
      return name;
    }
    return (await createStudioSession(api))?.name ?? null;
  } catch (error: unknown) {
    console.warn("[studio] pane terminal failed:", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

/** A unit-square rectangle in the panes area: 4px from the edges, 8px between neighbours (Figma 3b.1). */
function placed(rect: PaneRect): CSSProperties {
  return {
    position: "absolute",
    margin: 0,
    left: `calc(${rect.x * 100}% + ${EDGE_PX}px)`,
    top: `calc(${rect.y * 100}% + ${EDGE_PX}px)`,
    width: `calc(${rect.width * 100}% - ${GAP_PX}px)`,
    height: `calc(${rect.height * 100}% - ${GAP_PX}px)`,
    display: "flex",
    flexDirection: "column",
  };
}

function Divider({ frame, area, covered, onResize }: {
  frame: SplitFrame; area: RefObject<HTMLDivElement | null>; covered: boolean; onResize(ratio: number): void;
}) {
  const { axis, ratio, rect } = frame;
  const dragging = useRef(false);
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const box = area.current?.getBoundingClientRect();
    if (!dragging.current || !box) return;
    onResize(axis === "row"
      ? ((event.clientX - box.left) / Math.max(1, box.width) - rect.x) / Math.max(1e-6, rect.width)
      : ((event.clientY - box.top) / Math.max(1, box.height) - rect.y) / Math.max(1e-6, rect.height));
  };
  const stop = () => { dragging.current = false; };
  const at = axis === "row" ? rect.x + rect.width * ratio : rect.y + rect.height * ratio;
  const style: CSSProperties = axis === "row"
    ? { position: "absolute", left: `calc(${at * 100}% - ${EDGE_PX}px)`, width: GAP_PX, top: `${rect.y * 100}%`, height: `${rect.height * 100}%`, cursor: "col-resize" }
    : { position: "absolute", top: `calc(${at * 100}% - ${EDGE_PX}px)`, height: GAP_PX, left: `${rect.x * 100}%`, width: `${rect.width * 100}%`, cursor: "row-resize" };
  if (covered) return null;
  return (
    <div role="separator" aria-label="Resize panes" aria-orientation={axis === "row" ? "vertical" : "horizontal"}
      aria-valuemin={10} aria-valuemax={90} aria-valuenow={Math.round(ratio * 100)} tabIndex={-1} style={style}
      onPointerDown={(event) => { dragging.current = true; event.currentTarget.setPointerCapture(event.pointerId); }}
      onPointerMove={onPointerMove} onPointerUp={stop} onPointerCancel={stop} />
  );
}

/** A pane added by a split streams through an attachment of its own, so every visible pane stays live. */
function OwnAttachmentTerminal(props: Omit<Parameters<typeof TerminalView>[0], "attachManager">) {
  const [manager, setManager] = useState<AttachManager | null>(null);
  useEffect(() => {
    const created = createPaneAttachManager();
    // react-doctor-disable-next-line react-doctor/no-derived-state-effect -- an external resource made and disposed with the pane
    setManager(created);
    return () => created.dispose();
  }, []);
  if (!manager) return null;
  return <TerminalView {...props} attachManager={manager} />;
}

export interface StudioTerminalPanesProps {
  /** The Studio tab, which keeps its panes across a Desktop ↔ Studio switch. */
  tabId: string;
  sessionName: string;
  active: boolean;
  visualScale?: number;
  followAppTheme?: boolean;
  /** The Studio pane header's controls slot; the focused pane's controls render there. */
  controlsHost?: HTMLElement | null;
  /** Herdr Cmd+F, routed to the focused pane. */
  findRequest?: number;
}

export function StudioTerminalPanes({ tabId, sessionName, active, visualScale = 1, followAppTheme, controlsHost, findRequest = 0 }: StudioTerminalPanesProps) {
  const flagOn = useDesktopFlagLookup();
  const terminalThemes = flagOn("studio_v2_terminals");
  const teamSharing = flagOn("studio_v2_team_org") && flagOn("studio_v2_team_sharing");
  const { sessions, defaultName, savePaneTheme } = useStudioPaneThemeInputs(followAppTheme);
  const saved = useStudioPaneTrees((state) => state.trees[tabId]);
  const solo = useMemo(() => singlePaneTab(sessionName, newId), [sessionName]);
  const tree = saved?.origin === sessionName ? saved.tab : solo;
  const [notice, setNotice] = useState<Notice>(null);
  const splitting = useRef(false);
  const area = useRef<HTMLDivElement>(null);

  // The tree as it is now, for a split that finishes after an await.
  const latest = useCallback((): PaneTab => {
    const entry = useStudioPaneTrees.getState().trees[tabId];
    return entry?.origin === sessionName ? entry.tab : solo;
  }, [sessionName, solo, tabId]);
  const save = useCallback((next: PaneTab) => {
    useStudioPaneTrees.getState().save(tabId, { origin: sessionName, tab: next });
  }, [sessionName, tabId]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const split = useCallback(async (terminal: string, side: "right" | "down") => {
    if (splitting.current) return;
    const before = latest();
    const at = leaves(before.root).find((leaf) => leaf.terminal === terminal)?.id ?? before.focus;
    if (!splitPane(before, at, side, "pending", newId)) { setNotice("split-limit"); return; }
    splitting.current = true;
    let created: string | null;
    try {
      created = await startTerminalBeside(terminal);
    } finally {
      splitting.current = false;
    }
    if (!created) { setNotice("split-failed"); return; }
    // Other pane changes may have landed while the terminal started: split the tree as it is now.
    const now = latest();
    if (leaves(now.root).some((leaf) => leaf.terminal === created)) return;
    const from = leaves(now.root).find((leaf) => leaf.terminal === terminal)?.id ?? now.focus;
    const next = splitPane(now, from, side, created, newId);
    if (!next) { setNotice("split-limit"); return; }
    setNotice(null);
    save(next);
  }, [latest, save]);

  // L10.2 "Open to the side": the requested terminal joins this tab beside the focused pane, or is focused if it is here.
  const besideRequest = useStudioPaneTrees((state) => state.besideRequest);
  useEffect(() => {
    if (!besideRequest || besideRequest.tabId !== tabId) return;
    useStudioPaneTrees.getState().clearBeside();
    const current = latest();
    const already = leaves(current.root).find((leaf) => leaf.terminal === besideRequest.terminal);
    if (already) { save({ ...current, focus: already.id, zoom: null }); return; }
    const next = splitPane(current, current.focus, "right", besideRequest.terminal, newId);
    if (!next) { setNotice("split-limit"); return; }
    setNotice(null);
    save(next);
  }, [besideRequest, tabId, latest, save]);

  /** A pane's buttons and keys (split, focus, resize, zoom, close), on this tab's panes instead of the computer's. */
  const onPaneAction = useCallback((terminal: string, action: TerminalPaneAction) => {
    const current = latest();
    const leaf = leaves(current.root).find((candidate) => candidate.terminal === terminal);
    if (!leaf) return;
    const tab: PaneTab = { ...current, focus: leaf.id };
    switch (action.type) {
      case "split": void split(terminal, action.direction); return;
      case "focus": save(focusPane(tab, action.direction)); return;
      case "resize": save(resizeFocusedPane(tab, action.direction)); return;
      case "fullscreen": if (tab.root.type === "split") save(toggleZoom(tab)); return;
      case "close": {
        // The last pane stays; its terminal keeps running either way.
        const next = closePane(tab, leaf.id);
        if (next) { setNotice(null); save(next); }
        return;
      }
      default: return;
    }
  }, [latest, save, split]);

  const focusLeaf = useCallback((leafId: string) => {
    const current = latest();
    if (current.focus !== leafId && leaves(current.root).some((leaf) => leaf.id === leafId)) save({ ...current, focus: leafId });
  }, [latest, save]);

  // Cmd+F goes to the pane focused when it was pressed; the others keep the request they last saw.
  const [finds, setFinds] = useState<{ seen: number; byTerminal: Record<string, number> }>(() => ({ seen: findRequest, byTerminal: { [sessionName]: findRequest } }));
  const all = leaves(tree.root);
  const focusedTerminal = all.find((leaf) => leaf.id === tree.focus)?.terminal ?? sessionName;
  const splitFocused = useEffectEvent(() => onPaneAction(focusedTerminal, { type: "split", direction: "right" }));
  useEffect(() => {
    if (!active) return;
    const handleSplitRequest = (event: Event) => {
      if ((event as CustomEvent<unknown>).detail === tabId) splitFocused();
    };
    window.addEventListener(STUDIO_SPLIT_FOCUSED_PANE, handleSplitRequest);
    return () => window.removeEventListener(STUDIO_SPLIT_FOCUSED_PANE, handleSplitRequest);
  }, [active, tabId]);
  if (finds.seen !== findRequest) {
    const byTerminal: Record<string, number> = {};
    for (const leaf of all) if (finds.byTerminal[leaf.terminal] !== undefined) byTerminal[leaf.terminal] = finds.byTerminal[leaf.terminal]!;
    byTerminal[focusedTerminal] = findRequest;
    setFinds({ seen: findRequest, byTerminal });
  }

  const rects = paneRects(tree.root);
  const splitTab = tree.root.type === "split";
  // Figma 3b.1: once split, each pane has its own header, and its controls render there.
  const describe = useContext(StudioPaneDescribeContext);
  const [paneHosts, setPaneHosts] = useState<Record<string, HTMLElement | null>>({});
  // One stable ref callback per terminal: a new one each render would detach and re-attach it, setting state forever.
  const hostRefs = useRef(new Map<string, (element: HTMLElement | null) => void>());
  const paneHostRef = useCallback((terminal: string) => {
    let ref = hostRefs.current.get(terminal);
    if (!ref) {
      if (hostRefs.current.size > 64) hostRefs.current.clear();
      ref = (element: HTMLElement | null) => setPaneHosts((current) => (current[terminal] === element ? current : { ...current, [terminal]: element }));
      hostRefs.current.set(terminal, ref);
    }
    return ref;
  }, []);
  const renderTerminal = (leaf: PaneLeaf, focused: boolean, overrideId?: string | null) => {
    const props = {
      sessionName: leaf.terminal,
      active,
      focused: active && focused,
      visualScale,
      followAppTheme,
      paneTheme: studioPaneXtermTheme(overrideId),
      controlsHost: splitTab && describe ? paneHosts[leaf.terminal] ?? null : focused ? controlsHost : null,
      findRequest: finds.byTerminal[leaf.terminal] ?? 0,
      onPaneAction: (action: TerminalPaneAction) => onPaneAction(leaf.terminal, action),
    };
    // The tab's own terminal keeps the app's shared attachment it had before any split.
    return leaf.terminal === sessionName ? <TerminalView {...props} /> : <OwnAttachmentTerminal {...props} />;
  };

  return (
    <div ref={area} className="relative min-h-0 min-w-0 flex-1" data-studio-panes={all.length}>
      {all.map((leaf) => {
        const session = terminalThemes || teamSharing ? sessions.find(({ name }) => name === leaf.terminal) : undefined;
        const incarnation = terminalThemes ? session?.incarnation : undefined;
        const revision = session?.revision;
        const overrideId = terminalThemes ? session?.themeOverrideId ?? null : null;
        const focused = leaf.id === tree.focus;
        const zoomed = tree.zoom === leaf.id;
        const hidden = tree.zoom !== null && !zoomed;
        const header = splitTab && describe ? paneHosts[leaf.terminal] : focused ? controlsHost : null;
        const pane = describe?.(leaf.terminal);
        // A lone terminal fills the tab as before; split panes are bordered cards.
        const style: CSSProperties = splitTab
          ? { ...placed(zoomed ? FULL : rects.get(leaf.id) ?? FULL), display: "flex", flexDirection: "column", ...(zoomed ? { zIndex: 1 } : {}) }
          : { position: "absolute", inset: 0, display: "flex", flexDirection: "column" };
        return (
          // Keyed by terminal, which a tree holds at most once, so a split never remounts a terminal.
          <section key={leaf.terminal} data-pane={leaf.id} data-terminal={leaf.terminal} data-focused={splitTab ? String(focused) : undefined}
            aria-hidden={hidden || undefined} inert={hidden || undefined}
            className={splitTab ? "st-pane-card" : undefined} style={style}
            onPointerDownCapture={() => { if (!focused) focusLeaf(leaf.id); }}
            onFocusCapture={() => { if (!focused) focusLeaf(leaf.id); }}>
            {splitTab && pane ? (
                <StudioPaneHeader title={pane.title} path={pane.cwd} computer={pane.computer} agent={pane.agent} activity={pane.activity}
                  onOpenFolder={pane.onOpenFolder}
                  action={presencePaneAction(pane.status ? { agent: pane.agent ?? null, status: pane.status, kind: pane.kind } : null)}
                  status={pane.agent || (pane.status && pane.status !== "idle") ? pane.status : undefined} focused={focused}
                  statusStale={pane.stale} statusExplain={pane.explain} children={pane.children}
                  controlsRef={paneHostRef(leaf.terminal)} onClose={() => onPaneAction(leaf.terminal, { type: "close" })} />
            ) : null}
            {teamSharing && header && session?.status === "active" && session.incarnation && pane?.computer?.kind === "matrix"
              ? createPortal(<StudioDesktopTerminalSharing terminalId={leaf.terminal} version={session.incarnation}
                name={pane.title} computerName={pane.computer.name} />, header) : null}
            {splitTab && describe ? <EndTerminalConfirm tabId={tabId} paneSession={leaf.terminal} /> : null}
            {/* Figma 19.5 pane menu on right-click (and Shift+F10), acting on this pane. */}
            <ContextMenu label="Pane" sections={terminalPaneMenuSections({
              splitRight: () => onPaneAction(leaf.terminal, { type: "split", direction: "right" }),
              splitDown: () => onPaneAction(leaf.terminal, { type: "split", direction: "down" }),
              close: splitTab ? () => onPaneAction(leaf.terminal, { type: "close" }) : undefined,
              theme: incarnation && revision !== undefined ? {
                defaultName, choices: studioPaneThemeChoices, overrideId,
                onSelect: (id) => {
                  if (id !== overrideId) void savePaneTheme(leaf.terminal, incarnation, revision, id);
                },
                onEdit: () => openSettings("appearance"),
              } : undefined,
            })}>
              <div className="relative flex min-h-0 min-w-0 flex-1">{renderTerminal(leaf, focused, overrideId)}</div>
            </ContextMenu>
          </section>
        );
      })}
      {splitFrames(tree.root).map((frame) => (
        <Divider key={frame.id} frame={frame} area={area} covered={tree.zoom !== null} onResize={(ratio) => save(resizeSplit(latest(), frame.id, ratio))} />
      ))}
      {notice ? (
        <div role="status" className="pointer-events-none absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-md border px-3 py-1.5 text-xs"
          style={{ borderColor: "var(--studio-border-default, var(--border-subtle))", background: "var(--studio-surface-base, var(--bg-surface))", color: "var(--studio-text-muted, var(--text-secondary))" }}>
          {NOTICE_TEXT[notice]}
        </div>
      ) : null}
    </div>
  );
}
