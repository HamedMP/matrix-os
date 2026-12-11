import { terminalDisplayName } from "@matrix-os/ui/studio/model";
// Herdr panes in a Studio terminal tab (spec 2706 "Panes", Figma 3b.1): ⌘D / ⌘⇧D split the focused
// terminal with a new one on the same computer, laid out as client-side panes (Matrix splits are views, not
// Zellij panes). Closing a pane hides it; its terminal keeps running and stays in the sidebar.
import { useCallback, useContext, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@matrix-os/ui";
import { ComputerBindingContext } from "@matrix-os/ui/computers";
import { Folder, Search } from "lucide-react";
import { HerdrAgentMark } from "@matrix-os/ui/terminal/herdr-agent-mark";
import { SpaceChip, TerminalPaneTree, type PaneButton } from "@matrix-os/ui/terminal-pane-layout";
import type { XtermThemeOptions } from "@matrix-os/terminal-themes";
import {
  closePane, focusPane, leaves, MAX_PANES_PER_TAB, movePane, resizeFocusedPane, resizeSplit, singlePaneTab, splitPane, toggleZoom,
  type PaneLeaf, type PaneTab,
} from "@matrix-os/ui/terminal-pane-tree";
import { terminalDefaultBindings, terminalKeyboardPlatform, type TerminalPaneAction } from "@matrix-os/contracts";
import { HERDR_TERMINAL_WORKSPACE_ID } from "@matrix-os/contracts/herdr-terminals";
import { ContextMenu, formatShortcut, IconButton, isMacPlatform, openSettings, presencePaneAction, registerStudioCommand, studioKeyboardDefinition, STUDIO_SPLIT_FOCUSED_PANE, StudioPaneChildren, StudioPaneStatus, StudioPaneTitle, studioPaneThemeChoices, studioPaneXtermTheme, terminalPaneMenuSections, useStudioKeyboardCommands } from "@matrix-os/ui/studio";
import { EndTerminalConfirm } from "./EndTerminalDialog";
import { StudioPaneActionsContext, StudioPaneDescribeContext } from "./studio-pane-context";
import { useDesktopFlagLookup } from "./use-desktop-studio-flags";
import TerminalView from "../terminal/TerminalView";
import { StudioDesktopTerminalSharing } from "../terminal/DesktopTerminalSharing";
import { createPaneAttachManager } from "../terminal/terminal-runtime";
import type { AttachManager } from "../terminal/attach-manager";
import { createComputerTab } from "../terminal-window/computer-terminals";
import { localSessionName } from "../terminal-window/use-local-terminals";
import { LOCAL_TERMINAL_ADDRESS_PATTERN, LOCAL_TERMINAL_SESSION_PREFIX } from "../../../../shared/local-terminals";
import { currentStudioTerminalView } from "./studio-actions";
import { invoke } from "../../lib/operator";
import { useConnection } from "../../stores/connection";
import { useTabs } from "../../stores/tabs";
import { activeStudioMainTerminal, useStudioMainTerminal } from "./studio-main-terminal";
import {
  adoptStudioSession, captureRuntimeGeneration, createStudioSession, findStudioSession, isCurrentRuntimeGeneration, studioApi,
  studioTerminalNames, useStudioPaneThemeInputs, useStudioPaneTrees,
} from "../../lib/studio-terminal-host";

const NOTICE_MS = 5_000;
const MAX_FOLDER_LENGTH = 256;
const newId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 16);

type Notice = "split-limit" | "split-failed" | null;

const NOTICE_TEXT: Record<Exclude<Notice, null>, string> = {
  "split-limit": `This tab has ${MAX_PANES_PER_TAB} panes, the most it can hold. Close one to split again.`,
  "split-failed": "Couldn't start a terminal for the new pane. Try again.",
};

function paneShortcutHints(endsTerminal: boolean): Partial<Record<PaneButton, string>> {
  const mac = isMacPlatform();
  const bindings = terminalDefaultBindings("mac", terminalKeyboardPlatform(mac, navigator.platform));
  const keys: Record<PaneButton, keyof typeof bindings> = {
    "split-right": "split-right", "split-down": "split-down", zoom: "fullscreen", close: "close",
  };
  return Object.fromEntries(Object.entries(keys).flatMap(([button, key]) => {
    const binding = button === "close" && endsTerminal ? "Mod+Alt+W" : bindings[key];
    return binding ? [[button, formatShortcut(binding, mac)]] : [];
  }));
}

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

/** Choose an attachment once per panel so changing the tree's origin keeps surviving pane instances. */
function StudioLeafTerminal({ ownAttachment, ...props }: Omit<Parameters<typeof TerminalView>[0], "attachManager"> & { ownAttachment: boolean }) {
  const [ownsManager] = useState(ownAttachment);
  const [manager, setManager] = useState<AttachManager | null>(null);
  useEffect(() => {
    if (!ownsManager) return;
    const created = createPaneAttachManager();
    // react-doctor-disable-next-line react-doctor/no-derived-state-effect -- an external resource made and disposed with the pane
    setManager(created);
    return () => created.dispose();
  }, [ownsManager]);
  if (ownsManager && !manager) return null;
  return <TerminalView {...props} attachManager={manager ?? undefined} />;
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
  ownAttachment?: boolean;
  paneTheme?: XtermThemeOptions;
  /** The first-run appearance picker can keep a live attachment without giving it keyboard focus. */
  acceptsFocus?: boolean;
  snapshotKeyFor?: (sessionName: string) => string;
}

export function StudioTerminalPanes({ tabId, sessionName, active, visualScale = 1, followAppTheme, controlsHost, findRequest = 0, ownAttachment = false, paneTheme, acceptsFocus = true, snapshotKeyFor }: StudioTerminalPanesProps) {
  const flagOn = useDesktopFlagLookup();
  const terminalThemes = flagOn("studio_v2_terminals");
  const teamSharing = flagOn("studio_v2_team_org") && flagOn("studio_v2_team_sharing");
  const { sessions, defaultName, savePaneTheme } = useStudioPaneThemeInputs(followAppTheme);
  const saved = useStudioPaneTrees((state) => state.trees[tabId]);
  const solo = useMemo(() => singlePaneTab(sessionName, newId), [sessionName]);
  const tree = saved?.origin === sessionName ? saved.tab : solo;
  const [notice, setNotice] = useState<Notice>(null);
  const splitting = useRef(false);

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

  const describe = useContext(StudioPaneDescribeContext);
  const host = useContext(StudioPaneActionsContext);
  const all = leaves(tree.root);
  const splitTab = tree.root.type === "split";
  const focusedTerminal = all.find((leaf) => leaf.id === tree.focus)?.terminal ?? sessionName;
  const space = describe?.(focusedTerminal).space;
  const [renameRequest, setRenameRequest] = useState<{ terminal: string; sequence: number } | null>(null);
  const renameTarget = () => {
    const current = latest();
    const leaf = leaves(current.root).find(({ id }) => id === current.focus);
    if (!active || !leaf || currentStudioTerminalView()?.id !== tabId) return null;
    return describe?.(leaf.terminal).onRename || leaf.terminal === sessionName && host?.rename ? leaf.terminal : null;
  };
  useStudioKeyboardCommands(active ? {
    "terminal.rename": {
      canRun: () => Boolean(renameTarget()),
      run: () => {
        const terminal = renameTarget();
        if (terminal) setRenameRequest((previous) => ({ terminal, sequence: (previous?.sequence ?? 0) + 1 }));
      },
    },
  } : {});

  const splitFocused = useEffectEvent(() => onPaneAction(focusedTerminal, { type: "split", direction: "right" }));
  useEffect(() => {
    if (!active) return;
    const handleSplitRequest = (event: Event) => {
      if ((event as CustomEvent<unknown>).detail === tabId) splitFocused();
    };
    window.addEventListener(STUDIO_SPLIT_FOCUSED_PANE, handleSplitRequest);
    return () => window.removeEventListener(STUDIO_SPLIT_FOCUSED_PANE, handleSplitRequest);
  }, [active, tabId]);

  const binding = useContext(ComputerBindingContext);
  const describeRef = useRef(describe);
  useLayoutEffect(() => { describeRef.current = describe; }, [describe]);
  useLayoutEffect(() => {
    if (!active || !acceptsFocus) return;
    const split = studioKeyboardDefinition("terminal.split-right");
    const focus = studioKeyboardDefinition("terminal.focus");
    if (!split || !focus) return;
    let registered = true;

    function commandTerminal(): string | null {
      if (!registered) return null;
      if (!ownAttachment) {
        const { activeTabId } = useTabs.getState();
        const main = activeStudioMainTerminal(useStudioMainTerminal.getState().selection, activeTabId);
        if ((main?.tab.id ?? activeTabId) !== tabId) return null;
      }
      const current = latest();
      const terminal = leaves(current.root).find(({ id }) => id === current.focus)?.terminal;
      if (!terminal) return null;
      if (terminal.startsWith(LOCAL_TERMINAL_SESSION_PREFIX)) {
        const address = terminal.slice(LOCAL_TERMINAL_SESSION_PREFIX.length);
        const facts = describeRef.current?.(terminal);
        return LOCAL_TERMINAL_ADDRESS_PATTERN.test(address) && facts?.computer?.connection === "connected"
          && facts.status !== undefined ? terminal : null;
      }
      const target = binding?.current();
      const { api, runtimeSlot } = useConnection.getState();
      if (!api || target?.status !== "bound" || target.binding.kind !== "hosted"
        || target.binding.signal.aborted || target.binding.target.runtimeSlot !== runtimeSlot) return null;
      const session = findStudioSession(terminal);
      return session?.status === "active" && session.incarnation ? terminal : null;
    }

    const canRun = () => commandTerminal() !== null;
    const unregisterSplit = registerStudioCommand({
      id: split.id, title: split.title, group: split.group, canRun,
      run() {
        const terminal = commandTerminal();
        if (terminal) onPaneAction(terminal, { type: "split", direction: "right" });
      },
    });
    const unregisterFocus = registerStudioCommand({
      id: focus.id, title: focus.title, group: focus.group, canRun,
      run(direction) {
        const terminal = commandTerminal();
        if (terminal && typeof direction === "string") onPaneAction(terminal, { type: "focus", direction });
      },
    });
    return () => { registered = false; unregisterFocus(); unregisterSplit(); };
  }, [active, acceptsFocus, latest, onPaneAction, binding, ownAttachment, tabId]);

  // The host and the header can request find independently. Each request reaches only its intended terminal.
  const [finds, setFinds] = useState(() => ({ seen: findRequest, sequence: findRequest, byTerminal: { [sessionName]: findRequest } }));
  const findInPane = (terminal: string, seen = findRequest) => {
    const sequence = Math.max(seen, finds.sequence + 1);
    const byTerminal: Record<string, number> = {};
    for (const leaf of all) if (finds.byTerminal[leaf.terminal] !== undefined) byTerminal[leaf.terminal] = finds.byTerminal[leaf.terminal]!;
    byTerminal[terminal] = sequence;
    setFinds({ seen, sequence, byTerminal });
  };
  if (finds.seen !== findRequest) {
    if (findRequest > 0) findInPane(focusedTerminal);
    else setFinds({ ...finds, seen: 0 });
  }

  const [paneHosts, setPaneHosts] = useState<Record<string, HTMLElement | null>>({});
  // Stable ref per attached terminal, even while the pane is moved or zoomed.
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
  const onPaneButton = (leafId: string, button: PaneButton) => {
    const current = latest();
    const leaf = leaves(current.root).find(({ id }) => id === leafId);
    if (!leaf) return;
    if (button === "close" && host?.endPane) { host.endPane(leaf.terminal); return; }
    if (button === "close" && current.root.type === "leaf") { host?.hideTab(); return; }
    switch (button) {
      case "split-right": onPaneAction(leaf.terminal, { type: "split", direction: "right" }); break;
      case "split-down": onPaneAction(leaf.terminal, { type: "split", direction: "down" }); break;
      case "zoom": onPaneAction(leaf.terminal, { type: "fullscreen" }); break;
      case "close": onPaneAction(leaf.terminal, { type: "close" }); break;
    }
  };
  const paneInfo = (leaf: PaneLeaf) => {
    const pane = describe?.(leaf.terminal);
    const title = terminalDisplayName({
      tabName: pane?.title ?? (leaf.terminal === sessionName ? host?.title : undefined),
      cwd: pane?.cwd,
      paneId: leaf.terminal.startsWith(LOCAL_TERMINAL_SESSION_PREFIX) ? leaf.terminal.slice(LOCAL_TERMINAL_SESSION_PREFIX.length) : leaf.terminal,
    });
    const detail = [pane?.computer?.name, pane?.cwd ?? pane?.program?.name].filter(Boolean).join(" · ");
    const rename = pane?.onRename ?? (leaf.terminal === sessionName ? host?.rename : undefined);
    const renameTrigger = renameRequest?.terminal === leaf.terminal ? renameRequest.sequence
      : leaf.terminal === sessionName ? host?.renameRequest : undefined;
    const session = teamSharing ? sessions.find(({ name }) => name === leaf.terminal) : undefined;
    const action = presencePaneAction(pane?.status ? { agent: pane.agent ?? null, status: pane.status, kind: pane.kind } : null);
    return {
      title, detail, icon: <HerdrAgentMark agent={pane?.agent} size={13} />,
      extra: (
        <div className="flex shrink-0 items-center gap-1">
          {pane?.status && (pane.agent || pane.status !== "idle") ? <StudioPaneStatus status={pane.status} statusStale={pane.stale} statusExplain={pane.explain} /> : null}
          <StudioPaneChildren>{pane?.children}</StudioPaneChildren>
          {rename ? <StudioPaneTitle title={title} onRename={rename} renameRequest={renameTrigger} editableOnly /> : null}
          {action ? <Button tone="studio" variant="outline" size="sm" onClick={action.onClick}>{action.label}</Button> : null}
          {pane?.onOpenFolder ? <IconButton icon={Folder} label="Open folder view" onClick={pane.onOpenFolder} /> : null}
          <IconButton icon={Search} label={`Find in ${title}`} onClick={() => { focusLeaf(leaf.id); findInPane(leaf.terminal); }} />
          <span ref={paneHostRef(leaf.terminal)} />
          {session?.status === "active" && session.incarnation && pane?.computer?.kind === "matrix"
            ? <StudioDesktopTerminalSharing terminalId={leaf.terminal} version={session.incarnation} name={title} computerName={pane.computer.name} /> : null}
          {splitTab && describe ? <EndTerminalConfirm tabId={tabId} paneSession={leaf.terminal} /> : null}
        </div>
      ),
    };
  };
  const renderTerminal = (leaf: PaneLeaf, focused: boolean) => {
    const session = terminalThemes ? sessions.find(({ name }) => name === leaf.terminal) : undefined;
    const incarnation = session?.incarnation;
    const revision = session?.revision;
    const overrideId = session?.themeOverrideId ?? null;
    const controlSlot = host || splitTab && describe ? paneHosts[leaf.terminal] ?? null : focused ? controlsHost : null;
    return (
      <ContextMenu label="Pane" sections={terminalPaneMenuSections({
        splitRight: () => onPaneButton(leaf.id, "split-right"),
        splitDown: () => onPaneButton(leaf.id, "split-down"),
        close: host?.endPane || splitTab ? () => onPaneButton(leaf.id, "close") : undefined,
        theme: incarnation && revision !== undefined ? {
          defaultName, choices: studioPaneThemeChoices, overrideId,
          onSelect: (id) => { if (id !== overrideId) void savePaneTheme(leaf.terminal, incarnation, revision, id); },
          onEdit: () => openSettings("appearance"),
        } : undefined,
      }).map((section) => host?.endPane ? {
        ...section,
        items: section.items.map((item) => item.id === "close" ? { ...item, label: "Close terminal", shortcut: "Mod+Alt+W" } : item),
      } : section)}>
        <div className="relative flex min-h-0 min-w-0 flex-1">
          <StudioLeafTerminal sessionName={leaf.terminal} ownAttachment={ownAttachment || leaf.terminal !== sessionName}
            active={active} focused={acceptsFocus && active && focused} visualScale={visualScale} followAppTheme={followAppTheme}
            snapshotKey={snapshotKeyFor?.(leaf.terminal)}
            paneTheme={studioPaneXtermTheme(overrideId) ?? paneTheme} controlsHost={controlSlot} showPrimaryPaneActions={false}
            findRequest={finds.byTerminal[leaf.terminal] ?? 0} onPaneAction={(action) => onPaneAction(leaf.terminal, action)} />
        </div>
      </ContextMenu>
    );
  };

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col" data-studio-panes={all.length}>
      {space ? <div className="flex shrink-0 px-2 pt-1"><SpaceChip space={space} /></div> : null}
      <TerminalPaneTree embedded tab={tree} paneInfo={paneInfo} renderPane={renderTerminal} onPaneButton={onPaneButton} shortcutHints={paneShortcutHints(Boolean(host?.endPane))}
        onFocus={focusLeaf} onResize={(id, ratio) => save(resizeSplit(latest(), id, ratio))}
        onMove={(source, target, edge) => save(movePane(latest(), source, target, edge, newId))} />
      {notice ? (
        <div role="status" className="pointer-events-none absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-md border px-3 py-1.5 text-xs"
          style={{ borderColor: "var(--studio-border-default, var(--border-subtle))", background: "var(--studio-surface-base, var(--bg-surface))", color: "var(--studio-text-muted, var(--text-secondary))" }}>
          {NOTICE_TEXT[notice]}
        </div>
      ) : null}
    </div>
  );
}
