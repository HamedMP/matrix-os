"use client";

import { toast } from "sonner";
import { create } from "zustand";
import type { ChatAgentClient, OwnerAgentCreationRequest } from "@matrix-os/ui";
import { RABBITS_BUILTIN_PATH } from "@matrix-os/ui/rabbits";
import { useCanvasTransform } from "@/hooks/useCanvasTransform";
import { useWindowManager } from "@/hooks/useWindowManager";
import { isSelfHostedDocument } from "@/lib/self-host-mode";
import { useDesktopMode } from "@/stores/desktop-mode";
import { useWebStudioShell } from "@/stores/studio/studio-shell";

type OwnerChat = { client: ChatAgentClient; authorityKey: string; isCurrent(): boolean };
type CreationIntent = { windowId: string; ownerChat: OwnerChat };

const usePendingCreation = create<{ pending: CreationIntent | null }>(() => ({ pending: null }));
let ownerChat: OwnerChat | undefined;

export function registerWebRabbitCreationHost(host: OwnerChat) {
  ownerChat = host;
  return () => {
    if (ownerChat === host) ownerChat = undefined;
    if (usePendingCreation.getState().pending?.ownerChat === host) usePendingCreation.setState({ pending: null });
  };
}

export function openWebRabbitCreation() {
  const host = ownerChat;
  if (!host?.isCurrent()) {
    const message = "Agent creation is unavailable on this computer.";
    if (isSelfHostedDocument()) {
      toast.error(message, { action: { label: "Open Rabbits", onClick: () => useWindowManager.getState().openWindow("Rabbits", RABBITS_BUILTIN_PATH, 0) } });
    } else toast.error(message);
    return;
  }
  useWindowManager.getState().openWindow("Chat", "__chat__", 0);
  const { focusedWindowId, getWindow } = useWindowManager.getState();
  if (!focusedWindowId || getWindow(focusedWindowId)?.path !== "__chat__") {
    toast.error("Agent creation is unavailable on this computer.");
    return;
  }
  usePendingCreation.setState({ pending: { windowId: focusedWindowId, ownerChat: host } });
  const { active, available } = useWebStudioShell.getState();
  if (useDesktopMode.getState().mode === "canvas" && !(active && available)) {
    requestAnimationFrame(() => {
      const current = useWindowManager.getState();
      const target = current.getWindow(focusedWindowId);
      if (!target || target.minimized || current.focusedWindowId !== target.id || !host.isCurrent()) return;
      const canvas = useCanvasTransform.getState();
      canvas.focusOnWindow(target, canvas.containerRect?.width ?? window.innerWidth, canvas.containerRect?.height ?? window.innerHeight);
    });
  }
}

export function useWebRabbitCreationRequest(windowId: string | undefined, client: ChatAgentClient | undefined,
  authorityKey: string | undefined, available: boolean, options: Omit<OwnerAgentCreationRequest, "consume"> & { onOpened(): void }): OwnerAgentCreationRequest | undefined {
  const pending = usePendingCreation(state => state.pending);
  if (!available || !pending || pending.windowId !== windowId || pending.ownerChat.client !== client || pending.ownerChat.authorityKey !== authorityKey) return undefined;
  const { onOpened, onSetup, onStartChat } = options;
  return { onSetup, onStartChat, consume() {
    if (usePendingCreation.getState().pending !== pending) return false;
    usePendingCreation.setState({ pending: null });
    if (ownerChat !== pending.ownerChat || !ownerChat.isCurrent() || useWindowManager.getState().focusedWindowId !== pending.windowId) return false;
    onOpened();
    return true;
  } };
}
