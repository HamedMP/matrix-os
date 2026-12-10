"use client";

import { useMemo } from "react";
import { RabbitsHome, createRabbitsClient, useRabbitsInventorySource, type RabbitComputerSource, type RabbitsInventorySource } from "@matrix-os/ui/rabbits";
import { getShellMatrixClient, SHELL_DOCUMENT_SLOT } from "@/lib/matrix-client";
import { useWindowManager } from "@/hooks/useWindowManager";
import { useChatContext } from "@/stores/chat-context";

// The signed-in document owns this gateway route. Fleet inventory cannot select a different document's computer.
function useShellRabbitComputers(): RabbitComputerSource[] {
  return useMemo(() => [{
    id: SHELL_DOCUMENT_SLOT, label: "This computer",
    client: createRabbitsClient(getShellMatrixClient().computer(SHELL_DOCUMENT_SLOT).rabbits),
  }], []);
}

/**
 * One Rabbits inventory for a host that shows a count and an embedded gallery (Agents 3c.1): call once at the host
 * level and pass it to `ShellRabbitsTab` as `source`, so the badge and the gallery share one subscription.
 */
export function useShellRabbitsSource(): RabbitsInventorySource {
  return useRabbitsInventorySource(useShellRabbitComputers());
}

/** The `__rabbits__` built-in window on Web Desktop and Web Canvas (R.1). */
export function ShellRabbitsTab({ windowId, initialView = "gallery", onOpenChat, navigationTarget, studio = false, source, navigation = "sidebar" }: {
  windowId?: string;
  initialView?: "gallery" | "hatch";
  onOpenChat?: (chatId: string) => void;
  navigationTarget?: HTMLElement | null;
  studio?: boolean;
  /** Host-owned inventory from `useShellRabbitsSource`; omitted, the tab keeps its own. */
  source?: RabbitsInventorySource;
  /** "none" when the host (Agents) owns navigation. */
  navigation?: "sidebar" | "none";
}) {
  const ownComputers = useShellRabbitComputers();
  const computers = source?.computers ?? ownComputers;
  const hatchLaunch = useWindowManager((state) => {
    if (initialView !== "hatch" || !windowId) return undefined;
    const path = state.windows.find((entry) => entry.id === windowId)?.path;
    return path ? state.appLaunchTimes[path] : undefined;
  });
  const chat = useChatContext();
  const openChat = onOpenChat ?? (chat ? (chatId: string) => {
    chat.switchConversation(chatId);
    useWindowManager.getState().openWindow("Chat", "__chat__", 0);
  } : undefined);
  // Keep the client above the remount so reopening Hatch waits for its previous draft save.
  return <RabbitsHome key={hatchLaunch} computers={computers} initialView={initialView} studio={studio} {...(source ? { source } : {})} navigation={navigation}
    navigationTarget={navigation === "none" ? null : navigationTarget}
    onOpenChat={openChat ? (computerId, chatId) => { if (computerId === SHELL_DOCUMENT_SLOT) openChat(chatId); } : undefined} />;
}
