import { StateMessage } from "@mos/ui/components/state-message";
import { useParams } from "@tanstack/react-router";
import { MessageSquare, MonitorDown } from "lucide-react";
import type { ReactNode } from "react";

import { ChatView } from "./chat-view";
import { chats } from "./live";
import { NewChat } from "./new-chat";
import { useChatTab } from "./tabs";

const Centered = ({ children }: { children: ReactNode }) => (
  <div className="grid size-full place-items-center px-6">{children}</div>
);

export const ChatScreen = () => {
  const { tabId } = useParams({ from: "/chats/$tabId" });
  const tab = useChatTab(tabId);
  if (chats.availability !== "available") {
    return (
      <Centered>
        <StateMessage
          icon={<MonitorDown />}
          title="Chats need the desktop app"
          body="Chats run Claude Code and Codex on your own computer. Open Matrix on the desktop to start one."
        />
      </Centered>
    );
  }
  if (!tab) {
    return (
      <Centered>
        <StateMessage
          icon={<MessageSquare />}
          title="This chat is not open"
          body="It may have been discarded before the first message. Press ⌘N to start a new chat."
        />
      </Centered>
    );
  }
  return tab.sessionId ? (
    <ChatView key={tab.id} tab={tab} sessionId={tab.sessionId} />
  ) : (
    <NewChat key={tab.id} tab={tab} />
  );
};
