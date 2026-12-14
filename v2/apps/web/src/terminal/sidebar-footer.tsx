import { QuickStart, QuickStarts as Strip } from "@mos/ui/components/quick-start";
import { useRouter } from "@tanstack/react-router";
import { MessageSquare, SquareTerminal } from "lucide-react";

import { openNewChat } from "../chat/open";
import { useWorld } from "../world";
import { runNewTerminal } from "./keys";

export const QuickStarts = () => {
  const router = useRouter();
  const world = useWorld();
  return (
    <Strip label="Start here">
      <QuickStart icon={<MessageSquare />} label="New chat" keys="⌘N" onClick={() => openNewChat(router, world)} />
      <QuickStart
        icon={<SquareTerminal />}
        label="New terminal"
        keys="⌘T"
        onClick={() => runNewTerminal(router, world)}
      />
    </Strip>
  );
};
