import type { TerminalFacts } from "@mos/contracts";
import { ContextMenu, type ContextAction } from "@mos/ui/components/context-menu";
import { IconButton } from "@mos/ui/components/icon-button";
import { SessionTabRow } from "@mos/ui/components/session-tab-row";
import { SectionHeader } from "@mos/ui/components/sidebar-row";
import { StateMark } from "@mos/ui/components/state-mark";
import { useRouter } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, Pin, PinOff, Plus, X } from "lucide-react";
import { useState } from "react";

import { ChatTabRows, useOpenChatCount, useViewedChatTab } from "../chat/tabs-section";
import { useCurrentPlace } from "../keyboard/navigation";
import { useBindings } from "../keyboard/keymap";
import { useTerminals, useWorld } from "../world";
import { thisComputer, workspaceKeyOf } from "./actions";
import { factsFor, paneAgent, paneName, useTerminalFacts } from "./facts";
import { runNewTerminal } from "./keys";
import { SessionMark } from "./marks";
import { renamePane } from "./rename";
import { closeSessionTab, openSessionTab } from "./session-tabs";
import { requestClose } from "./end-terminal";
import { canMoveTab, focusPane, moveTab, pinTab, useWorkspace, type Pane, type Tab } from "./store";
import { panesOf } from "./tree";

const AgentState = ({ facts }: { facts: TerminalFacts | undefined }) => {
  const agent = paneAgent(facts);
  return agent && agent.status !== "idle" ? <StateMark status={agent.status} /> : null;
};

export const TerminalTabsSection = () => {
  const world = useWorld();
  const router = useRouter();
  const terminals = useTerminals();
  const bindings = useBindings();
  const facts = useTerminalFacts();
  const current = useCurrentPlace();
  const computer = thisComputer(world);
  const key = computer ? workspaceKeyOf(computer.id) : "";
  const workspace = useWorkspace(key);
  const [expanded, setExpanded] = useState(true);
  const chats = useOpenChatCount();
  const viewingChat = useViewedChatTab() !== undefined;
  if (!computer) return null;

  const here = !viewingChat && current?.kind === "computer" && current.computerId === computer.id;
  const left = bindings.session;
  const factsOf = (pane: Pane | undefined) => (pane ? factsFor(facts, pane.sessionId) : undefined);
  const menu = (tab: Tab): ContextAction[] => [
    {
      id: "pin",
      label: tab.pinned ? "Unpin tab" : "Pin tab",
      icon: tab.pinned ? <PinOff /> : <Pin />,
      onSelect: () => pinTab(key, tab.id),
    },
    ...(canMoveTab(workspace, tab.id, -1)
      ? [{ id: "up", label: "Move up", icon: <ArrowUp />, onSelect: () => moveTab(key, tab.id, -1) }]
      : []),
    ...(canMoveTab(workspace, tab.id, 1)
      ? [{ id: "down", label: "Move down", icon: <ArrowDown />, onSelect: () => moveTab(key, tab.id, 1) }]
      : []),
    {
      id: "close",
      label: "Close tab",
      icon: <X />,
      onSelect: () => closeSessionTab(router, world, { kind: "terminal", key, tabId: tab.id, computerId: computer.id }),
    },
  ];

  return (
    <>
      <SectionHeader
        label={`Tabs · ${computer.name}`}
        count={workspace.tabs.length + chats}
        expanded={expanded}
        onToggle={() => setExpanded(!expanded)}
        actions={
          <IconButton size="sm" label="New terminal ⌘T" icon={<Plus />} onClick={() => runNewTerminal(router, world)} />
        }
      />
      {expanded ? (
        <>
          {workspace.tabs.map((tab, index) => {
            const focused = workspace.panes[tab.focused];
            const label = paneName(focused, factsOf(focused));
            const selected = here && tab.id === workspace.selected;
            const panes = panesOf(tab.tree);
            const entry = { kind: "terminal", key, tabId: tab.id, computerId: computer.id } as const;
            return (
              <ContextMenu key={tab.id} actions={menu(tab)}>
                <SessionTabRow
                  icon={<SessionMark facts={factsOf(focused)} />}
                  label={label}
                  meta={<AgentState facts={factsOf(focused)} />}
                  selected={selected && panes.length < 2}
                  pinned={tab.pinned ?? false}
                  {...(index < 9 ? { numberHint: `${left}${index + 1}` } : {})}
                  {...(selected ? { closeHint: `${left}W` } : {})}
                  onSelect={() => openSessionTab(router, entry)}
                  onClose={() => closeSessionTab(router, world, entry)}
                  closeLabel={`Close ${label}`}
                  onRename={(name) => renamePane(terminals, key, tab.focused, name)}
                >
                  {panes.length > 1
                    ? panes.map((paneId) => {
                        const pane = workspace.panes[paneId];
                        const name = paneName(pane, factsOf(pane));
                        return (
                          <SessionTabRow
                            key={paneId}
                            nested
                            icon={<SessionMark facts={factsOf(pane)} />}
                            label={name}
                            meta={<AgentState facts={factsOf(pane)} />}
                            selected={selected && paneId === tab.focused}
                            onSelect={() => {
                              focusPane(key, paneId);
                              openSessionTab(router, entry);
                            }}
                            onClose={() => requestClose(key, [paneId])}
                            closeLabel={`Close ${name}`}
                            onRename={(next) => renamePane(terminals, key, paneId, next)}
                          />
                        );
                      })
                    : null}
                </SessionTabRow>
              </ContextMenu>
            );
          })}
          <ChatTabRows offset={workspace.tabs.length} left={left} />
        </>
      ) : null}
    </>
  );
};
