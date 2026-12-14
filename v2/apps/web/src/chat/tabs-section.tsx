import { HarnessIcon } from "@mos/ui/components/harness-icon";
import { Kbd } from "@mos/ui/components/kbd";
import { MachineChip } from "@mos/ui/components/machine-chip";
import { SessionTabRow } from "@mos/ui/components/session-tab-row";
import { SidebarRow } from "@mos/ui/components/sidebar-row";
import { StatusDot } from "@mos/ui/components/status";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { MessageSquare } from "lucide-react";

import { computerIcon, computerStatus } from "../labels";
import { useWorld } from "../world";
import { openNewChat, showChat } from "./open";
import { closeChatTab, useChatTabs, type ChatTab } from "./tabs";

export const useViewedChatTab = () =>
  useRouterState({
    select: (state) => {
      const match = state.matches.at(-1);
      const tabId: unknown = match?.routeId === "/chats/$tabId" ? Reflect.get(match.params, "tabId") : undefined;
      return typeof tabId === "string" ? tabId : undefined;
    },
  });

export const useOpenChatCount = () => useChatTabs().filter((tab) => tab.open).length;

const chipName = (name: string) => name.split(" ")[0] ?? name;

const harnessIcon = (tab: ChatTab) => (tab.harness ? <HarnessIcon harness={tab.harness} /> : <MessageSquare />);

export const ChatTabRows = ({ offset, left }: { readonly offset: number; readonly left: string }) => {
  const world = useWorld();
  const router = useRouter();
  const viewed = useViewedChatTab();
  const open = useChatTabs().filter((tab) => tab.open);

  const close = (tab: ChatTab) => {
    closeChatTab(tab.id);
    if (tab.id !== viewed) return;
    const next = open.find((candidate) => candidate.id !== tab.id);
    if (next) void showChat(router, next.id);
    else void router.navigate({ to: "/" });
  };

  const mixed = new Set(open.map((tab) => tab.computerId)).size > 1;
  return open.map((tab, index) => {
    const computer = world.computers.find((candidate) => candidate.id === tab.computerId);
    const number = offset + index + 1;
    return (
      <SessionTabRow
        key={tab.id}
        icon={harnessIcon(tab)}
        label={tab.title}
        meta={
          <>
            {tab.status === "working" || tab.status === "needs-you" || tab.status === "failed" ? (
              <StatusDot status={tab.status} />
            ) : null}
            {computer && mixed ? (
              <MachineChip
                name={chipName(computer.name)}
                icon={computerIcon(computer)}
                status={computerStatus(computer)}
              />
            ) : null}
          </>
        }
        selected={tab.id === viewed}
        {...(number <= 9 ? { numberHint: `${left}${number}` } : {})}
        {...(tab.id === viewed ? { closeHint: `${left}W` } : {})}
        onSelect={() => void showChat(router, tab.id)}
        onClose={() => close(tab)}
        closeLabel={tab.sessionId ? `Close ${tab.title}. The chat is kept.` : `Discard ${tab.title}`}
      />
    );
  });
};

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
