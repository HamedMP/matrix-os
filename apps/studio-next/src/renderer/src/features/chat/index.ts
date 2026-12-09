import { MessageSquare } from "lucide-react";
import { createElement } from "react";
import { defineFeature, type ShellContext } from "@/platform/feature";
import { useComputerFilter } from "@/shell/computer-filter";
import { FeaturePlaceholder } from "@/ui/placeholder";

// SCAFFOLD PLACEHOLDER. Owner: Chat journey (every harness and model). Replace the surface;
// keep the ids ("chat" kind, "chat.new" command) so other features can open chats.
const openChat = (ctx: ShellContext, computer: string | null) =>
  ctx.openTab({ kind: "chat", title: "New chat", computer, params: {} });

export default defineFeature({
  id: "chat",
  surfaces: {
    chat: {
      icon: MessageSquare,
      component: () => createElement(FeaturePlaceholder, { title: "Chat", icon: MessageSquare, frames: "J2 Delegate, chat sections" }),
    },
  },
  commands: [
    {
      id: "chat.new", title: "New chat", keys: "mod+n", group: "Chat",
      run: (ctx) => { openChat(ctx, useComputerFilter.getState().slot ?? ctx.computers[0]?.slot ?? null); },
    },
  ],
  newTab: [{ id: "chat.new-tab", label: "Chat", icon: MessageSquare, order: 20, hint: "⌘N", run: (ctx, computer) => { openChat(ctx, computer); } }],
});
