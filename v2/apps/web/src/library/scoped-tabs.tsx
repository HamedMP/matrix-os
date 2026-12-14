import type { WorldSnapshot } from "@mos/client";
import { Button } from "@mos/ui/components/button";
import type { ContextAction } from "@mos/ui/components/context-menu";
import { SessionTreeRow, type SessionTreeData } from "@mos/ui/components/session-tree-row";
import { SidebarSection } from "@mos/ui/components/sidebar-section";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, MessageSquare, Pin, PinOff, Plus, X } from "lucide-react";
import { useEffect, useState } from "react";

import { useViewedChatTab } from "../chat/tabs-section";
import { useBindings } from "../keyboard/keymap";
import { placeOfMatch } from "../keyboard/navigation";
import { computerShortName } from "../labels";
import { ScopeNewSessionMenu } from "../shell/place-bar";
import { portFor, requestClose } from "../terminal/end-terminal";
import { factsFor, paneName } from "../terminal/facts";
import { renamePane } from "../terminal/rename";
import { closeSessionTab, openSessionTab, publishVisibleTabs, type SessionTab } from "../terminal/session-tabs";
import { canMoveTab, focusPane, moveTab, pinTab, useAllWorkspaces, type Tab } from "../terminal/store";
import { panesOf } from "../terminal/tree";
import { useDispatch, useWorld } from "../world";
import { openItem, useEffectiveScope, useFactsByComputer, type LiveItem } from "./live";
import { rowAction } from "./row-action";
import type { Scope } from "./scope";
import { scopedRows } from "./tab-tree";

export const scopeName = (world: WorldSnapshot, scope: Scope) => {
  switch (scope.kind) {
    case "all":
      return "All computers";
    case "computer":
      return world.computers.find((computer) => computer.id === scope.computerId)?.name ?? "Computer";
    case "project":
      return world.projects.find((project) => project.id === scope.projectId)?.name ?? "Project";
    case "space":
      return world.spaces.find((space) => space.id === scope.spaceId)?.name ?? "Space";
  }
};

const useShownTab = () =>
  useRouterState({
    select: (state) => {
      const match = state.matches.at(-1);
      const place = placeOfMatch(match);
      if (Reflect.get(match?.search ?? {}, "view") !== undefined) return undefined;
      if (place?.kind === "computer") return `computer:${place.computerId}`;
      if (place?.kind === "space") return `space:${place.spaceId}`;
      return undefined;
    },
  });

export const ScopedTabs = ({ items }: { readonly items: readonly LiveItem[] }) => {
  const world = useWorld();
  const router = useRouter();
  const dispatch = useDispatch();
  const left = useBindings().session;
  const scope = useEffectiveScope();
  const workspaces = useAllWorkspaces();
  const factsOf = useFactsByComputer();
  const viewedChat = useViewedChatTab();
  const shown = useShownTab();
  const [expanded, setExpanded] = useState(true);
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const [now, setNow] = useState(Date.now);
  const rows = scopedRows(world, scope, items, folded);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    publishVisibleTabs(
      expanded ? rows.map(({ item }) => item.tab ?? { kind: "saved", open: () => openItem(router, item) }) : [],
    );
  });
  const toggle = (id: string) =>
    setFolded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const selectedOf = (entry: SessionTab) =>
    entry.kind === "chat"
      ? entry.id === viewedChat
      : viewedChat === undefined && entry.key === shown && workspaces[entry.key]?.selected === entry.tabId;
  const menu = (key: string, tab: Tab, close: () => void): ContextAction[] => {
    const workspace = workspaces[key];
    return [
      {
        id: "pin",
        label: tab.pinned ? "Unpin tab" : "Pin tab",
        shortcut: "P",
        icon: tab.pinned ? <PinOff /> : <Pin />,
        onSelect: () => pinTab(key, tab.id),
      },
      ...(workspace && canMoveTab(workspace, tab.id, -1)
        ? [{ id: "up", label: "Move up", shortcut: "⇧↑", icon: <ArrowUp />, onSelect: () => moveTab(key, tab.id, -1) }]
        : []),
      ...(workspace && canMoveTab(workspace, tab.id, 1)
        ? [
            {
              id: "down",
              label: "Move down",
              shortcut: "⇧↓",
              icon: <ArrowDown />,
              onSelect: () => moveTab(key, tab.id, 1),
            },
          ]
        : []),
      { id: "close", label: "End terminal", shortcut: "Delete", icon: <X />, onSelect: close },
    ];
  };

  const sessions = rows.flatMap(({ item, id, depth, children }, index): SessionTreeData[] => {
    const entry = item.tab;
    const terminal = entry?.kind === "terminal" ? entry : undefined;
    const workspace = terminal && workspaces[terminal.key];
    const tab = workspace?.tabs.find((candidate) => candidate.id === terminal?.tabId);
    const panes = tab ? panesOf(tab.tree) : [];
    const split = panes.length > 1;
    const focused = tab && workspace?.panes[tab.focused];
    const selected = !!entry && selectedOf(entry);
    const facts = factsOf(item.computerId);
    const fact = factsFor(facts, focused?.sessionId ?? item.sessionIds[0] ?? null);
    const saved =
      item.session ?? world.sessions.find((s) => s.computerId === item.computerId && item.sessionIds.includes(s.id));
    const computer = world.computers.find((c) => c.id === item.computerId);
    const count = children + (split ? panes.length : 0);
    const open = !folded.has(id);
    const action = entry
      ? {
          label:
            entry.kind === "chat"
              ? `Archive ${item.title}`
              : split
                ? `End all ${panes.length} terminals`
                : `End ${item.title}`,
          close: () => closeSessionTab(router, world, entry, id),
        }
      : rowAction(item, id, scope, world, dispatch);
    const row: SessionTreeData = {
      id,
      depth,
      branch: count ? { expanded: open, count, toggle: () => toggle(id) } : undefined,
      name: fact?.name ?? saved?.name,
      title: item.title,
      childKind: item.childKind,
      agent: fact?.agent?.harness ?? saved?.harness ?? item.harness,
      icon: item.kind === "chat" && !item.harness ? <MessageSquare className="size-4 shrink-0" /> : undefined,
      status: item.status,
      startedAt: fact?.startedAt ?? saved?.startedAt,
      computer: scope.kind !== "computer" && computer ? computerShortName(computer) : undefined,
      selected: selected && (!split || !open),
      pinned: tab?.pinned,
      numberHint: index < 9 ? `${left}${index + 1}` : undefined,
      closeHint: selected ? `${left}W` : undefined,
      closeLabel: action.label,
      onSelect: () => openItem(router, item),
      onClose: action.close,
      menu: tab && terminal ? menu(terminal.key, tab, action.close) : undefined,
      onRename:
        tab && terminal ? (name) => renamePane(portFor(terminal.key), terminal.key, tab.focused, name) : undefined,
    };
    if (!terminal || !workspace || !tab || !split || !open) return [row];
    return [
      row,
      ...panes.flatMap((paneId): SessionTreeData[] => {
        const pane = workspace.panes[paneId];
        if (!pane) return [];
        const info = factsFor(facts, pane.sessionId);
        const title = paneName(pane, info);
        return [
          {
            id: paneId,
            depth: depth + 1,
            title,
            agent: info?.agent?.harness,
            status: info?.agent?.state,
            selected: selected && paneId === tab.focused,
            onSelect: () => {
              focusPane(terminal.key, paneId);
              openSessionTab(router, terminal);
            },
            onClose: () => requestClose(terminal.key, [paneId], true, paneId),
            closeLabel: `End ${title}`,
            onRename: (name) => renamePane(portFor(terminal.key), terminal.key, paneId, name),
          },
        ];
      }),
    ];
  });

  const name = scopeName(world, scope);
  return (
    <SidebarSection
      label={`Tabs · ${name}`}
      count={rows.length}
      expanded={expanded}
      onToggle={() => setExpanded(!expanded)}
      hint={`${left}1–9`}
      actions={
        <ScopeNewSessionMenu
          trigger={
            <Button variant="ghost" size="icon-sm" title="New session · ↵" aria-label={`New session in ${name}`}>
              <Plus />
            </Button>
          }
        />
      }
    >
      {sessions.length ? (
        <ul aria-label={`Sessions in ${name}`}>
          {sessions.map((session) => (
            <SessionTreeRow key={session.id} session={session} now={now} />
          ))}
        </ul>
      ) : (
        <p className="px-2 py-1.5 text-small text-pretty text-muted-foreground">
          Nothing open in {name}. ⌘T starts a terminal, ⌘N a chat.
        </p>
      )}
    </SidebarSection>
  );
};
