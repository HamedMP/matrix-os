import { TerminalsError, type TerminalsPort } from "@mos/client";
import type { SessionId } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { IconButton } from "@mos/ui/components/icon-button";
import { MachineChip } from "@mos/ui/components/machine-chip";
import { Popover } from "@mos/ui/components/popover";
import { SessionTabRow } from "@mos/ui/components/session-tab-row";
import { SectionHeader, SidebarRow } from "@mos/ui/components/sidebar-row";
import { useRouter } from "@tanstack/react-router";
import { MessageSquare, Plus, SquareTerminal } from "lucide-react";
import { useState } from "react";

import { ChatTabRows, ClosedChatList, useOpenChatCount, useViewedChatTab } from "../chat/tabs-section";
import { openNewChat } from "../chat/open";
import { computerIcon, computerStatus } from "../labels";
import { useTerminals, useWorld } from "../world";
import { thisComputer, workspaceKeyOf } from "./actions";
import { runNewTerminal } from "./keys";
import { closeTab, forgetBackground, openTab, selectTab, useWorkspace } from "./store";
import { paneTitle } from "./titles";

const endInBackground = async (terminals: TerminalsPort, key: string, sessionId: SessionId) => {
  try {
    await terminals.end(sessionId);
    forgetBackground(key, sessionId);
  } catch (error) {
    if (!(error instanceof TerminalsError)) throw error;
    if (error.reason === "rejected") forgetBackground(key, sessionId);
  }
};

export const TerminalTabsSection = () => {
  const world = useWorld();
  const router = useRouter();
  const terminals = useTerminals();
  const computer = thisComputer(world);
  const key = computer ? workspaceKeyOf(computer.id) : "";
  const workspace = useWorkspace(key);
  const [expanded, setExpanded] = useState(true);
  const chats = useOpenChatCount();
  const viewingChat = useViewedChatTab() !== undefined;
  if (!computer) return null;

  const show = () => void router.navigate({ to: "/computers/$computerId", params: { computerId: computer.id } });
  const chip = <MachineChip name={computer.name} icon={computerIcon(computer)} status={computerStatus(computer)} />;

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
          {workspace.tabs.map((tab) => {
            const label = paneTitle(workspace.panes[tab.focused]);
            return (
              <SessionTabRow
                key={tab.id}
                icon={<SquareTerminal />}
                label={label}
                meta={chip}
                selected={tab.id === workspace.selected && !viewingChat}
                onSelect={() => {
                  selectTab(key, tab.id);
                  show();
                }}
                onClose={() => closeTab(key, tab.id)}
                closeLabel={`Close ${label}. It keeps running.`}
              />
            );
          })}
          <ChatTabRows />
          <Popover title="Open a session" trigger={<SidebarRow icon={<Plus />} label="Open a session…" />}>
            <Button variant="ghost" size="md" onClick={() => runNewTerminal(router, world)}>
              <SquareTerminal />
              New terminal
            </Button>
            <Button variant="ghost" size="md" onClick={() => openNewChat(router, world)}>
              <MessageSquare />
              New chat
            </Button>
            <ClosedChatList />
            {workspace.background.length === 0 ? (
              <p className="text-small text-muted-foreground">Terminals you close keep running and show up here.</p>
            ) : (
              <div className="flex flex-col gap-1">
                <span className="text-caption text-muted-foreground">Running in the background</span>
                {workspace.background.map((pane) => (
                  <div key={pane.id} className="flex items-center gap-1.5">
                    <span className="min-w-0 flex-1 truncate">{paneTitle(pane)}</span>
                    <Button
                      onClick={() => {
                        openTab(key, pane);
                        show();
                      }}
                    >
                      Open
                    </Button>
                    <Button
                      variant="ghost"
                      onClick={() => {
                        if (pane.sessionId) void endInBackground(terminals, key, pane.sessionId);
                      }}
                    >
                      End
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </Popover>
        </>
      ) : null}
    </>
  );
};
