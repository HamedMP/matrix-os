import type { SessionId } from "@mos/contracts";
import { useEffect, useRef, type RefObject } from "react";

import { setViewedSession } from "../notifications/notify";
import { useWorld } from "../world";
import { ChatHeader } from "./chat-header";
import { folderForPlace, folderOfSession } from "./folder";
import { useChatState } from "./live";
import { thisComputer } from "./open";
import { PanelToggle, usePanelKeys } from "./panel/controls";
import { SidePanel, type PanelChat } from "./panel/side-panel";
import { ChatSplit } from "./panel/split";
import { addPanelTab } from "./panel/state";
import { openChatTerminal, chatWorkspaceKey } from "./panel/terminal-pane";
import { setDraft, type ChatTab } from "./tabs";
import { ChatThread } from "./thread";
import { UsageReadout } from "./usage";
import { workspaceOf } from "../terminal/store";

const useApprovalJump = (scroll: RefObject<HTMLDivElement | null>) => {
  useEffect(() => {
    const jump = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || event.code !== "KeyJ") return;
      const card = scroll.current?.querySelector<HTMLElement>("[data-approval]");
      if (!card) return;
      event.preventDefault();
      card.scrollIntoView({ block: "nearest" });
      card.focus();
    };
    window.addEventListener("keydown", jump);
    return () => window.removeEventListener("keydown", jump);
  }, [scroll]);
};

export const ChatView = ({ tab, sessionId }: { tab: ChatTab; sessionId: SessionId }) => {
  const world = useWorld();
  const state = useChatState(sessionId);
  const scroll = useRef<HTMLDivElement>(null);
  const computer = world.computers.find((candidate) => candidate.id === tab.computerId) ?? thisComputer(world);
  const folder = state.session ? folderOfSession(world, tab, state.session.cwd) : folderForPlace(world, tab);

  useEffect(() => {
    setViewedSession(sessionId);
    return () => setViewedSession(null);
  }, [sessionId]);
  useApprovalJump(scroll);
  usePanelKeys(tab.id);

  const sideChat = (text: string) => {
    const id = addPanelTab(tab.id, "side-chat");
    if (text) setDraft(`side-${id}`, text);
  };
  const openTerminal = () => {
    if (workspaceOf(chatWorkspaceKey(tab.id)).tabs.length === 0) openChatTerminal(tab.id, folder);
    addPanelTab(tab.id, "terminal");
  };
  const chat: PanelChat | null = computer
    ? { chatId: tab.id, title: tab.title, sessionId, projectId: tab.projectId, computer, folder }
    : null;

  return (
    <section aria-label={tab.title} className="flex size-full min-h-0 flex-col">
      <ChatHeader
        tab={tab}
        trailing={
          <>
            <UsageReadout state={state} />
            <PanelToggle chatId={tab.id} />
          </>
        }
      />
      <ChatSplit
        chatId={tab.id}
        main={
          <ChatThread
            sessionId={sessionId}
            draftKey={tab.id}
            folder={folder}
            scrollRef={scroll}
            onSideChat={sideChat}
            onOpenTerminal={openTerminal}
          />
        }
        panel={chat ? <SidePanel chat={chat} /> : null}
      />
    </section>
  );
};
