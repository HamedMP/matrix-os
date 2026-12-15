import { HarnessIcon } from "./driver";
import { Kbd } from "@mos/ui/components/kbd";
import { SidebarRow } from "@mos/ui/components/sidebar-row";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { MessageSquare } from "lucide-react";

import { useWorld } from "../world";
import { openNewChat, showChat } from "./open";
import { useChatTabs, type ChatTab } from "./tabs";

export const useViewedChatTab = () =>
  useRouterState({
    select: (state) => {
      const match = state.matches.at(-1);
      const tabId: unknown = match?.routeId === "/chats/$tabId" ? Reflect.get(match.params, "tabId") : undefined;
      return typeof tabId === "string" ? tabId : undefined;
    },
  });

const harnessIcon = (tab: ChatTab) =>
  tab.driver || tab.harness ? <HarnessIcon harness={tab.driver ?? tab.harness} /> : <MessageSquare />;

export const ClosedChatList = () => {
  const router = useRouter();
  const closed = useChatTabs()
    .filter((tab) => !tab.open && tab.sessionId)
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 20);
  if (closed.length === 0) return null;
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-caption text-muted-foreground">Closed chats</span>
      {closed.map((tab) => (
        <SidebarRow
          key={tab.id}
          icon={harnessIcon(tab)}
          label={tab.title}
          onClick={() => void showChat(router, tab.id)}
        />
      ))}
    </div>
  );
};

export const NewChatRow = () => {
  const router = useRouter();
  const world = useWorld();
  return (
    <SidebarRow
      icon={<MessageSquare />}
      label="New chat"
      meta={<Kbd>⌘N</Kbd>}
      onClick={() => openNewChat(router, world)}
    />
  );
};
