import type { WorldSnapshot } from "@mos/client";
import type { TerminalFacts } from "@mos/contracts";
import { ComputerTag } from "@mos/ui/components/computer-tag";
import { ContextMenu, type ContextAction } from "@mos/ui/components/context-menu";
import { IconButton } from "@mos/ui/components/icon-button";
import { SessionTabRow } from "@mos/ui/components/session-tab-row";
import { SectionHeader } from "@mos/ui/components/sidebar-row";
import { StateMark } from "@mos/ui/components/state-mark";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, GitBranch, Pin, PinOff, Plus, X } from "lucide-react";
import { useEffect, useState } from "react";

import { useViewedChatTab } from "../chat/tabs-section";
import { useBindings } from "../keyboard/keymap";
import { placeOfMatch } from "../keyboard/navigation";
import { computerIcon, computerShortName } from "../labels";
import { factsFor, paneAgent, paneName } from "../terminal/facts";
import { runNewTerminal } from "../terminal/keys";
import { SessionMark } from "../terminal/marks";
import { renamePane } from "../terminal/rename";
import { requestClose } from "../terminal/end-terminal";
import { closeSessionTab, openSessionTab, publishVisibleTabs, type SessionTab } from "../terminal/session-tabs";
import { canMoveTab, focusPane, moveTab, pinTab, useAllWorkspaces, type Pane, type Tab } from "../terminal/store";
import { panesOf } from "../terminal/tree";
import { useTerminals, useWorld } from "../world";
import { itemInScope, openItem, useAllItems, useEffectiveScope, useFactsByComputer, type LiveItem } from "./live";
import type { Scope } from "./scope";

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

const AgentState = ({ facts }: { readonly facts: TerminalFacts | undefined }) => {
  const agent = paneAgent(facts);
  return agent && agent.status !== "idle" ? <StateMark status={agent.status} /> : null;
};

/** Which open tab the main area shows, so its row reads as selected. */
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

/** The sidebar's Tabs: every open terminal and chat in the selected computer, project or Space. */
export const ScopedTabs = () => {
  const world = useWorld();
  const router = useRouter();
  const terminals = useTerminals();
  const bindings = useBindings();
  const scope = useEffectiveScope();
  const workspaces = useAllWorkspaces();
  const factsOf = useFactsByComputer();
  const viewedChat = useViewedChatTab();
  const shown = useShownTab();
  const [expanded, setExpanded] = useState(true);
  const scoped = useAllItems().filter((item) => itemInScope(world, scope, item));
  const open = scoped.filter((item) => item.tab !== undefined);
  // A Space's tabs are its saved sessions too, open or not, as in the prototype.
  const saved = scope.kind === "space" ? scoped.filter((item) => item.tab === undefined) : [];
  const items = [...open, ...saved];
  const tabs = items.flatMap((item) => (item.tab ? [item.tab] : []));
  const left = bindings.session;
  const tagged = scope.kind !== "computer";

  useEffect(() => {
    publishVisibleTabs(tabs);
  });

  const selectedOf = (tab: SessionTab) => {
    if (tab.kind === "chat") return tab.id === viewedChat;
    if (viewedChat !== undefined) return false;
    const owner = tab.spaceId ? `space:${tab.spaceId}` : `computer:${tab.computerId}`;
    return owner === shown && workspaces[tab.key]?.selected === tab.tabId;
  };

  const tag = (item: LiveItem) => {
    if (!tagged) return null;
    const computer = world.computers.find((candidate) => candidate.id === item.computerId);
    return computer ? (
      <ComputerTag name={computerShortName(computer)} icon={computerIcon(computer)} title={computer.name} />
    ) : null;
  };

  const menu = (key: string, tab: Tab, entry: SessionTab): ContextAction[] => {
    const workspace = workspaces[key];
    return [
      {
        id: "pin",
        label: tab.pinned ? "Unpin tab" : "Pin tab",
        icon: tab.pinned ? <PinOff /> : <Pin />,
        onSelect: () => pinTab(key, tab.id),
      },
      ...(workspace && canMoveTab(workspace, tab.id, -1)
        ? [{ id: "up", label: "Move up", icon: <ArrowUp />, onSelect: () => moveTab(key, tab.id, -1) }]
        : []),
      ...(workspace && canMoveTab(workspace, tab.id, 1)
        ? [{ id: "down", label: "Move down", icon: <ArrowDown />, onSelect: () => moveTab(key, tab.id, 1) }]
        : []),
      {
        id: "close",
        label: "Close tab",
        icon: <X />,
        shortcut: `${left}W`,
        onSelect: () => closeSessionTab(router, world, entry),
      },
    ];
  };

  const row = (item: LiveItem, index: number) => {
    const entry = item.tab;
    const detail = item.branch ? (
      <>
        <GitBranch />
        <span className="truncate">{item.branch}</span>
      </>
    ) : null;
    if (!entry)
      return (
        <SessionTabRow
          key={item.id}
          icon={item.mark}
          label={item.title}
          detail={detail}
          meta={
            <>
              {item.status === "working" || item.status === "needs-you" || item.status === "failed" ? (
                <StateMark status={item.status} />
              ) : null}
              {tag(item)}
            </>
          }
          selected={false}
          onSelect={() => openItem(router, item)}
        />
      );
    const selected = selectedOf(entry);
    const hints = {
      ...(index < 9 ? { numberHint: `${left}${index + 1}` } : {}),
      ...(selected ? { closeHint: `${left}W` } : {}),
    };
    if (entry.kind === "chat") {
      const status = item.status;
      return (
        <SessionTabRow
          key={item.id}
          icon={item.mark}
          label={item.title}
          detail={detail}
          meta={
            <>
              {status === "working" || status === "needs-you" || status === "failed" ? (
                <StateMark status={status} />
              ) : null}
              {tag(item)}
            </>
          }
          selected={selected}
          {...hints}
          onSelect={() => openSessionTab(router, entry)}
          onClose={() => closeSessionTab(router, world, entry)}
          closeLabel={`Close ${item.title}. The chat is kept.`}
        />
      );
    }
    const workspace = workspaces[entry.key];
    const tab = workspace?.tabs.find((candidate) => candidate.id === entry.tabId);
    if (!workspace || !tab) return null;
    const facts = factsOf(entry.computerId);
    const factsOfPane = (pane: Pane | undefined) => (pane ? factsFor(facts, pane.sessionId) : undefined);
    const panes = panesOf(tab.tree);
    return (
      <ContextMenu key={item.id} actions={menu(entry.key, tab, entry)}>
        <SessionTabRow
          icon={item.mark}
          label={item.title}
          detail={detail}
          meta={
            <>
              <AgentState facts={factsOfPane(workspace.panes[tab.focused])} />
              {tag(item)}
            </>
          }
          selected={selected && panes.length < 2}
          pinned={tab.pinned ?? false}
          {...hints}
          onSelect={() => openSessionTab(router, entry)}
          onClose={() => closeSessionTab(router, world, entry)}
          closeLabel={`Close ${item.title}`}
          onRename={(name) => renamePane(terminals, entry.key, tab.focused, name)}
        >
          {panes.length > 1
            ? panes.map((paneId) => {
                const pane = workspace.panes[paneId];
                const name = paneName(pane, factsOfPane(pane));
                return (
                  <SessionTabRow
                    key={paneId}
                    nested
                    icon={<SessionMark facts={factsOfPane(pane)} />}
                    label={name}
                    meta={<AgentState facts={factsOfPane(pane)} />}
                    selected={selected && paneId === tab.focused}
                    onSelect={() => {
                      focusPane(entry.key, paneId);
                      openSessionTab(router, entry);
                    }}
                    onClose={() => requestClose(entry.key, [paneId])}
                    closeLabel={`Close ${name}`}
                    onRename={(next) => renamePane(terminals, entry.key, paneId, next)}
                  />
                );
              })
            : null}
        </SessionTabRow>
      </ContextMenu>
    );
  };

  const name = scopeName(world, scope);
  return (
    <>
      <SectionHeader
        label={`Tabs · ${name}`}
        count={items.length}
        expanded={expanded}
        onToggle={() => setExpanded(!expanded)}
        actions={
          <IconButton
            size="sm"
            label={`New terminal in ${name} ⌘T`}
            icon={<Plus />}
            onClick={() => runNewTerminal(router, world)}
          />
        }
      />
      {expanded ? (
        items.length === 0 ? (
          <p className="px-2 py-1.5 text-small text-pretty text-faint-foreground">
            Nothing open in {name}. ⌘T starts a terminal, ⌘N a chat.
          </p>
        ) : (
          items.map((item, index) => row(item, index))
        )
      ) : null}
    </>
  );
};
