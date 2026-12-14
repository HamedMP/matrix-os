import { NewTerminalMenuButton } from "@mos/ui/components/new-session-menu";
import { QuickStart, QuickStarts as Strip } from "@mos/ui/components/quick-start";
import { useRouter } from "@tanstack/react-router";
import { MessageSquare } from "lucide-react";

import { openNewChat } from "../chat/open";
import { ScopeNewSessionMenu } from "../shell/place-bar";
import { useWorld } from "../world";

export const QuickStarts = () => {
  const router = useRouter();
  const world = useWorld();
  return (
    <Strip label="Start here">
      <QuickStart icon={<MessageSquare />} label="New chat" keys="⌘N" onClick={() => openNewChat(router, world)} />
      <ScopeNewSessionMenu side="top" trigger={<NewTerminalMenuButton />} />
    </Strip>
  );
};
