"use client";

import { createContext, useContext, useLayoutEffect } from "react";
import { toast } from "sonner";
import { create } from "zustand";
import type { ChatAgentClient, OwnerAgentCreationRequest } from "@matrix-os/ui";
import { useCanvasTransform } from "@/hooks/useCanvasTransform";
import type { ChatState } from "@/hooks/useChatState";
import { useWindowManager } from "@/hooks/useWindowManager";
import { getGatewayUrl } from "@/lib/gateway";
import { useCommandStore } from "@/stores/commands";
import { useDesktopMode } from "@/stores/desktop-mode";
import { useWebStudioShell } from "@/stores/studio/studio-shell";

export const NewRabbitOwnerSessionContext = createContext<(() => boolean) | null>(null);

type CreationIntent = { windowId: string; client: ChatAgentClient; authorityKey: string; isCurrent(): boolean };
type CreationCallbacks = Omit<OwnerAgentCreationRequest, "consume"> & { onOpened(): void };
const usePendingCreation = create<{ pending: CreationIntent | null }>(() => ({ pending: null }));
const commandId = "action:new-rabbit";
const unavailable = () => toast.error("Agent creation is unavailable on this computer.");

export function useWebNewRabbitLauncher(chat: ChatState | null | undefined, enabled: boolean) {
  const isOwnerSessionCurrent = useContext(NewRabbitOwnerSessionContext);
  const client = chat?.agentClient;
  const authorityKey = chat?.authorityKey;
  const gatewayUrl = chat?.gatewayUrl;
  const isChatAuthorityCurrent = chat?.isCurrentAuthority;
  const personal = !chat?.collaborationView;
  useLayoutEffect(() => {
    if (!enabled) return;
    let active = true;
    const isCurrent = () => active && personal && isOwnerSessionCurrent?.() === true
      && isChatAuthorityCurrent?.() === true && gatewayUrl === getGatewayUrl();
    const commands = useCommandStore.getState();
    commands.register([{ id: commandId, label: "New rabbit", group: "Actions", keywords: ["create", "agent"], execute() {
      if (!client?.setupChat || !authorityKey || !isCurrent()) { unavailable(); return; }
      useWindowManager.getState().openWindow("Chat", "__chat__", 0);
      const { getWindow, focusedWindowId } = useWindowManager.getState();
      if (!focusedWindowId || getWindow(focusedWindowId)?.path !== "__chat__") { unavailable(); return; }
      usePendingCreation.setState({ pending: { windowId: focusedWindowId, client, authorityKey, isCurrent } });
      if (useDesktopMode.getState().mode === "canvas" && !useWebStudioShell.getState().active) {
        requestAnimationFrame(() => {
          const current = useWindowManager.getState();
          const target = current.getWindow(focusedWindowId);
          if (!target || target.minimized || current.focusedWindowId !== target.id || !isCurrent()) return;
          const canvas = useCanvasTransform.getState();
          canvas.focusOnWindow(target, canvas.containerRect?.width ?? window.innerWidth, canvas.containerRect?.height ?? window.innerHeight);
        });
      }
    } }]);
    return () => {
      active = false;
      commands.unregister([commandId]);
      if (usePendingCreation.getState().pending?.isCurrent === isCurrent) usePendingCreation.setState({ pending: null });
    };
  }, [enabled, client, authorityKey, gatewayUrl, isChatAuthorityCurrent, isOwnerSessionCurrent, personal]);
}

export function useWebNewRabbitRequest(windowId: string | undefined, client: ChatAgentClient | undefined,
  authorityKey: string | undefined, visible: boolean, { onOpened, onSetup, onStartChat }: CreationCallbacks): OwnerAgentCreationRequest | undefined {
  const pending = usePendingCreation(state => state.pending);
  if (!visible || !pending || pending.windowId !== windowId || pending.client !== client || pending.authorityKey !== authorityKey) return undefined;
  return { onSetup, onStartChat, consume() {
    if (usePendingCreation.getState().pending !== pending) return false;
    usePendingCreation.setState({ pending: null });
    if (!pending.isCurrent() || useWindowManager.getState().focusedWindowId !== pending.windowId) return false;
    onOpened();
    return true;
  } };
}
