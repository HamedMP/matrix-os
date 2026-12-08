"use client";

import { useMemo } from "react";
import { RabbitsHome, createRabbitsClient, type RabbitComputerSource } from "@matrix-os/ui/rabbits";
import { getGatewayUrl } from "@/lib/gateway";
import { useWindowManager } from "@/hooks/useWindowManager";
import { useChatContext } from "@/stores/chat-context";

const DOCUMENT_COMPUTER_ID = "current";

// The signed-in document owns this gateway route. Fleet inventory cannot select a different document's computer.
function useShellRabbitComputers(): RabbitComputerSource[] {
  return useMemo(() => [{ id: DOCUMENT_COMPUTER_ID, label: "This computer", client: createRabbitsClient({ baseUrl: getGatewayUrl() }) }], []);
}

/** The `__rabbits__` built-in window on Web Desktop and Web Canvas (R.1). */
export function ShellRabbitsTab({ initialView = "gallery", onOpenChat, navigationTarget, studio = false }: {
  windowId?: string;
  initialView?: "gallery" | "hatch";
  onOpenChat?: (chatId: string) => void;
  navigationTarget?: HTMLElement | null;
  studio?: boolean;
}) {
  const computers = useShellRabbitComputers();
  const chat = useChatContext();
  const openChat = onOpenChat ?? (chat ? (chatId: string) => {
    chat.switchConversation(chatId);
    useWindowManager.getState().openWindow("Chat", "__chat__", 0);
  } : undefined);
  return <RabbitsHome computers={computers} initialView={initialView} navigationTarget={navigationTarget} studio={studio}
    onOpenChat={openChat ? (computerId, chatId) => { if (computerId === DOCUMENT_COMPUTER_ID) openChat(chatId); } : undefined} />;
}
