"use client";

import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ListFilter, Pencil, Search } from "lucide-react";
import type { TerminalPaneAction } from "@matrix-os/contracts";
import { defaultSpaceColor, TerminalPaneTree, TerminalTabBar, type PaneButton } from "@matrix-os/ui/terminal-pane-layout";
import { leaves, movePane, resizeSplit, type PaneTab } from "@matrix-os/ui/terminal-pane-tree";
import { HerdrAgentMark } from "@matrix-os/ui/terminal/herdr-agent-mark";
import type { TerminalSidebarRow } from "@matrix-os/ui/terminal-status-sidebar";
import { Button } from "@matrix-os/ui";
import { ContextMenu, Menu, Status, StudioInfoTip, formatShortcut, isMacPlatform, presenceActivity, presencePaneAction, statusLabel, studioPaneThemeChoices, studioPaneXtermTheme, terminalPaneMenuSections, webTerminalPaneMenuKeys } from "@matrix-os/ui/studio";
import { terminalDisplayName } from "@matrix-os/ui/studio/model";
import { TerminalPaneSurface, type TerminalPaneSurfaceProps } from "./TerminalPaneSurface";
import { PaneControlsHostContext, StudioPaneChromeContext, type StudioPaneChrome, type StudioPaneRenameRequest } from "./studio-pane-chrome";
import { TERMINAL_INPUT_EVENT, type TerminalInputEventDetail } from "./terminal-input-event";
import { genId, type Tab } from "./terminal-layout";
import { parseTerminalRefKey } from "./terminal-session-id";
import { studioHerdrTab } from "./studio-herdr-layout";

const BUTTON_ACTION: Record<PaneButton, TerminalPaneAction> = {
  "split-right": { type: "split", direction: "right" },
  "split-down": { type: "split", direction: "down" },
  zoom: { type: "fullscreen" },
  close: { type: "close" },
};

function sendPaneInput(paneId: string, action: "clear" | "search") {
  window.dispatchEvent(new CustomEvent<TerminalInputEventDetail>(TERMINAL_INPUT_EVENT, { detail: { paneId, action } }));
}

function displayPaneTitle(chrome: StudioPaneChrome, terminal?: string, cwd?: string): string {
  return chrome.titleOf(terminal, cwd)
    ?? terminalDisplayName({ cwd: chrome.cwdOf?.(terminal) ?? cwd, paneId: terminal ?? "Starting shell" });
}

interface HeaderExtrasProps {
  chrome: StudioPaneChrome;
  paneId: string;
  terminal?: string;
  title: string;
  focused: boolean;
  menuRenameRequest: number;
  renameExact?: StudioPaneRenameRequest;
  register(id: string, host: HTMLElement | null): void;
}

function RenamePane({ title, keyboardRequest, menuRequest, renameExact, focused, onRename }: {
  title: string; keyboardRequest: number; menuRequest: number; renameExact?: StudioPaneRenameRequest;
  focused: boolean; onRename(name: string): void;
}) {
  const [draft, setDraft] = useState<{ name: string; commit?: StudioPaneRenameRequest["commit"] } | null>(null);
  const [seen, setSeen] = useState({ keyboardRequest, menuRequest, renameExact });
  const focusField = useCallback((field: HTMLInputElement | null) => { field?.focus(); }, []);
  if (keyboardRequest !== seen.keyboardRequest || menuRequest !== seen.menuRequest || renameExact !== seen.renameExact) {
    setSeen({ keyboardRequest, menuRequest, renameExact });
    if (renameExact && renameExact !== seen.renameExact) setDraft({ name: title, commit: renameExact.commit });
    else if (menuRequest > seen.menuRequest || (keyboardRequest > seen.keyboardRequest && focused)) setDraft({ name: title });
  }
  if (draft === null) return <Button variant="ghost" size="sm" aria-label="Rename terminal" onClick={() => setDraft({ name: title })}><Pencil aria-hidden size={13} /></Button>;
  return <form onSubmit={(event) => {
    event.preventDefault();
    if (draft.name.trim()) (draft.commit ?? onRename)(draft.name.trim());
    setDraft(null);
  }}><input aria-label="Rename terminal" ref={focusField} maxLength={120} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })}
    onKeyDown={(event) => { if (event.key === "Escape") setDraft(null); event.stopPropagation(); }} /></form>;
}

function PaneStatus({ presence }: { presence: ReturnType<NonNullable<StudioPaneChrome["presenceOf"]>> | undefined }) {
  const reason = typeof presence?.explain === "string" ? presence.explain : presence?.explain?.join(" ");
  const children = presence?.children ?? [];
  const indicator = presence && (presence.status !== "idle" || presence.agent || children.length > 0)
    ? <Status status={presence.status} stale={presence.stale} dot /> : null;
  return indicator && (reason || children.length > 0) ? (
    <StudioInfoTip label="Terminal status details" trigger={indicator} position="bottom">
      <div className="ph-no-capture">
        {reason ? <p>{reason}</p> : null}
        {children.length > 0 ? <ul>{children.map((child) => <li key={child.id}>{child.title} · {statusLabel(child.status)}</li>)}</ul> : null}
      </div>
    </StudioInfoTip>
  ) : indicator;
}

function HeaderExtras({ chrome, paneId, terminal, title, focused, menuRenameRequest, renameExact, register }: HeaderExtrasProps) {
  const controls = useCallback((host: HTMLSpanElement | null) => register(paneId, host), [paneId, register]);
  const presence = chrome.presenceOf?.(terminal);
  const limit = presencePaneAction(presence);
  return <>
    <PaneStatus presence={presence} />
    {limit ? <Button variant="ghost" size="sm" onClick={limit.onClick}>{limit.label}</Button> : null}
    {terminal && chrome.rename ? <RenamePane title={title} keyboardRequest={chrome.renameRequest ?? 0} menuRequest={menuRenameRequest}
      focused={focused} renameExact={renameExact} onRename={(name) => chrome.rename?.(terminal, name)} /> : null}
    <Button variant="ghost" size="sm" aria-label="Find in terminal" onClick={() => sendPaneInput(paneId, "search")}><Search aria-hidden size={13} /></Button>
    {terminal ? chrome.shareControl?.(terminal) : null}
    <span ref={controls} className="st-pane-header-controls" />
  </>;
}

interface StudioTerminalLayoutProps {
  tab: Tab;
  tabs: readonly Tab[];
  focusedPaneId?: string | null;
  zoomedPaneId: string | null;
  renameRequest?: StudioPaneRenameRequest | null;
  onFocusPane(paneId: string): void;
  onSelectTab(tabId: string): void;
  onCloseTab(tabId: string): void;
  onAction(paneId: string, action: TerminalPaneAction): void;
  onEdit(tabId: string, edit: (tab: PaneTab) => PaneTab): void;
  surface: Omit<TerminalPaneSurfaceProps, "paneId" | "cwd" | "sessionId" | "claudeMode" | "startupCommand" | "compatMode" | "isFocused" | "onFocus" | "paneTheme" | "unavailable">;
  unavailableSessionIds: readonly string[];
}

export function WebStudioTerminalLayout({ tab, tabs, focusedPaneId, zoomedPaneId, renameRequest, onFocusPane, onSelectTab, onCloseTab, onAction, onEdit, surface, unavailableSessionIds }: StudioTerminalLayoutProps) {
  const chrome = useContext(StudioPaneChromeContext);
  const [controls, setControls] = useState<Record<string, HTMLElement>>({});
  const [menuRename, setMenuRename] = useState<{ paneId: string; count: number } | null>(null);
  const register = useCallback((id: string, host: HTMLElement | null) => {
    setControls((current) => {
      if (host === current[id] || (!host && !current[id])) return current;
      if (host) return { ...current, [id]: host };
      const next = { ...current };
      delete next[id];
      return next;
    });
  }, []);
  const { view, panes } = studioHerdrTab(tab, focusedPaneId, zoomedPaneId);
  const findRequest = chrome?.findRequest ?? 0;
  const seenFind = useRef(findRequest);
  useEffect(() => {
    if (findRequest > seenFind.current) sendPaneInput(view.focus, "search");
    seenFind.current = findRequest;
  }, [findRequest, view.focus]);
  if (!chrome) return null;
  const mac = isMacPlatform();
  const keys = webTerminalPaneMenuKeys(mac);
  const focused = panes.get(view.focus);
  const titleOf = (terminal?: string, cwd?: string) => displayPaneTitle(chrome, terminal, cwd);
  const end = (paneId: string) => {
    const pane = panes.get(paneId);
    if (!pane?.sessionId || !chrome.requestCloseTerminal) return false;
    chrome.requestCloseTerminal({
      terminalRef: pane.sessionId, title: titleOf(pane.sessionId, pane.cwd), paneId, windowId: chrome.windowId,
    });
    return true;
  };
  return <>
    <WebStudioTerminalTabs tabs={tabs} activeTabId={tab.id} focusedPaneId={view.focus} chrome={chrome} onSelect={onSelectTab} onClose={onCloseTab} />
    {chrome.summarySlot ? createPortal(panes.size > 1 ? `${panes.size} panes · ${titleOf(focused?.sessionId, focused?.cwd)}` : titleOf(focused?.sessionId, focused?.cwd), chrome.summarySlot) : null}
    <TerminalPaneTree tab={view} embedded paneKey={(leaf) => leaf.id}
      shortcutHints={{ "split-right": keys.splitRight ?? undefined, "split-down": keys.splitDown ?? undefined,
        close: chrome.requestCloseTerminal ? formatShortcut("Mod+Alt+W", mac) : undefined }}
      onFocus={onFocusPane} onPaneButton={(paneId, action) => {
        if (action !== "close" || !end(paneId)) onAction(paneId, BUTTON_ACTION[action]);
      }}
      onResize={(id, ratio) => onEdit(tab.id, (current) => resizeSplit(current, id, ratio))}
      onMove={(source, target, edge) => onEdit(tab.id, (current) => movePane(current, source, target, edge, genId))}
      paneInfo={(leaf) => {
        const pane = panes.get(leaf.id);
        const terminal = pane?.sessionId;
        const title = titleOf(terminal, pane?.cwd);
        const presence = chrome.presenceOf?.(terminal);
        return {
          title, closeLabel: terminal && chrome.requestCloseTerminal ? "Close terminal" : undefined,
          detail: [chrome.cwdOf?.(terminal) ?? pane?.cwd, presenceActivity(presence)].filter(Boolean).join(" · "),
          icon: <HerdrAgentMark agent={presence?.agent} decorative size={14} />,
          extra: <HeaderExtras chrome={chrome} paneId={leaf.id} terminal={terminal} title={title} focused={leaf.id === view.focus}
            renameExact={renameRequest?.paneId === leaf.id ? renameRequest : undefined}
            menuRenameRequest={menuRename?.paneId === leaf.id ? menuRename.count : 0} register={register} />,
        };
      }}
      renderPane={(leaf, isFocused) => {
        const pane = panes.get(leaf.id);
        if (!pane) return null;
        const { sessionId } = pane;
        const theme = chrome.themeOf?.(sessionId);
        const menu = terminalPaneMenuSections({
          splitRight: () => onAction(leaf.id, BUTTON_ACTION["split-right"]),
          splitDown: () => onAction(leaf.id, BUTTON_ACTION["split-down"]),
          close: () => onAction(leaf.id, BUTTON_ACTION.close),
          end: sessionId && chrome.requestCloseTerminal ? () => end(leaf.id) : undefined,
          rename: sessionId && chrome.rename ? () => setMenuRename((current) => ({ paneId: leaf.id, count: (current?.count ?? 0) + 1 })) : undefined,
          clearScrollback: () => sendPaneInput(leaf.id, "clear"),
          theme: theme ? { ...theme, defaultName: "Terminal appearance", choices: studioPaneThemeChoices } : undefined,
        }, keys);
        return <PaneControlsHostContext.Provider value={controls[leaf.id] ?? null}>
          {sessionId ? chrome.paneOverlay?.(sessionId, leaf.id, chrome.windowId) : null}
          <ContextMenu sections={menu} label="Pane">
            <div className="st-terminal-pane-body min-h-0 min-w-0 flex-1">
              <TerminalPaneSurface {...surface} paneId={leaf.id} sessionId={sessionId} cwd={pane.cwd} compatMode={pane.compatMode}
                claudeMode={pane.claudeMode === true} startupCommand={pane.startupCommand} onFocus={onFocusPane}
                isFocused={isFocused} paneTheme={studioPaneXtermTheme(theme?.overrideId)} unavailable={!!sessionId && unavailableSessionIds.includes(sessionId)} />
            </div>
          </ContextMenu>
        </PaneControlsHostContext.Provider>;
      }} />
  </>;
}

function WebStudioTerminalTabs({ tabs, activeTabId, focusedPaneId, chrome, onSelect, onClose }: {
  tabs: readonly Tab[]; activeTabId: string; focusedPaneId: string; chrome: StudioPaneChrome;
  onSelect(tabId: string): void; onClose(tabId: string): void;
}) {
  const [space, setSpace] = useState<string | null>(null);
  const rows = new Map<string, TerminalSidebarRow>();
  const spaces = new Map<string, { firstTab: string; label: string }>();
  const views = tabs.map((tab) => {
    const layout = studioHerdrTab(tab, null, null);
    const panes = leaves(layout.view.root);
    const workspaceId = parseTerminalRefKey(panes[0]?.terminal ?? "")?.workspaceId ?? null;
    if (workspaceId && !spaces.has(workspaceId)) spaces.set(workspaceId, { firstTab: tab.id, label: chrome.workspaceNameOf?.(workspaceId) ?? "Workspace" });
    for (const pane of panes) {
      const presence = chrome.presenceOf?.(pane.terminal);
      rows.set(pane.id, { key: pane.id, name: displayPaneTitle(chrome, pane.terminal, layout.panes.get(pane.id)?.cwd), machine: { id: workspaceId ?? tab.id, name: chrome.computer.name, remote: true },
        ...(presence?.status === "working" ? { status: "working" } : {}), ...(presence?.agent ? { agent: presence.agent } : {}) });
    }
    return { id: tab.id, key: panes[0]!.id, terminals: panes.map(({ id }) => id), workspaceId };
  });
  const activeSpace = views.find(({ id }) => id === activeTabId)?.workspaceId ?? null;
  const selected = space && space === activeSpace ? spaces.get(space) : undefined;
  const chooseSpace = (id: string, firstTab: string) => { setSpace(id); if (id !== activeSpace) onSelect(firstTab); };
  return <div className="flex shrink-0 items-center">
    <div className="min-w-0 flex-1">
      <TerminalTabBar tabs={selected ? views.filter((tab) => tab.workspaceId === space) : views} selectedKey={focusedPaneId}
        space={selected && space ? { label: selected.label, machine: chrome.computer.name, color: defaultSpaceColor(space) } : null}
        row={(key) => rows.get(key)} icon={(row) => <HerdrAgentMark agent={row?.agent} size={14} decorative />}
        onClose={onClose} onSelect={(key) => { const selectedTab = views.find((item) => item.key === key); if (selectedTab) onSelect(selectedTab.id); }} />
    </div>
    {(spaces.size > 1 || selected || (spaces.size > 0 && views.some((tab) => tab.workspaceId === null))) ? <div className="shrink-0 pr-1">
      <Menu label="Terminal spaces" sections={[{ id: "spaces", radio: true, items: [
        { id: "all", label: "All spaces", checked: !selected, onSelect: () => setSpace(null) },
        ...[...spaces].map(([id, entry]) => ({ id, label: entry.label, checked: Boolean(selected && id === space), onSelect: () => chooseSpace(id, entry.firstTab) })),
      ] }]} trigger={<Button variant="ghost" size="sm" aria-label="Select terminal space"><ListFilter aria-hidden size={14} /></Button>} />
    </div> : null}
  </div>;
}
