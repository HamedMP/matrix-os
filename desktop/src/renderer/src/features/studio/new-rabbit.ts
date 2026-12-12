import { toast } from "sonner";
import { create } from "zustand";
import type { ChatAgentClient, OwnerAgentCreationRequest } from "@matrix-os/ui";
import type { ApiClient } from "../../lib/api";
import { useConnection } from "../../stores/connection";
import { useTabs } from "../../stores/tabs";
import { focusApp } from "../desktop-shell/app-switching";
import { openChatIndex } from "../mission-control/navigation-roots";
import { activateStudioTab, useStudioTabsView } from "./studio-actions";
import { isDesktopStudioFlagOn, useDesktopStudioGate } from "./use-desktop-studio-flags";

export const NEW_RABBIT_FLAG = "studio_v2_rabbits";
type CreationIntent = { tabId: string; api: ApiClient; ownerId: string; runtimeSlot: string; authGeneration: number };
type CreationCallbacks = Omit<OwnerAgentCreationRequest, "consume"> & { onOpened(): void };
const usePendingCreation = create<{ pending: CreationIntent | null }>(() => ({ pending: null }));
const available = () => useDesktopStudioGate.getState().shell === true && isDesktopStudioFlagOn(NEW_RABBIT_FLAG);

export function openDesktopNewRabbit() {
  const { status, api, userId, runtimeSlot, authGeneration } = useConnection.getState();
  if (!available() || status !== "signed-in" || !api || !userId) {
    toast.error("Agent creation is unavailable on this computer.");
    return;
  }
  const retained = useTabs.getState().tabs.find(tab => tab.kind === "work" && !tab.closable && tab.workRoute === "chat" && !tab.sharedScopeId);
  const tabId = retained?.id ?? openChatIndex();
  if (useStudioTabsView.getState().mounted) activateStudioTab(tabId);
  else focusApp(tabId);
  usePendingCreation.setState({ pending: { tabId, api, ownerId: userId, runtimeSlot, authGeneration } });
}

export function useDesktopNewRabbitRequest(tabId: string | undefined, client: ChatAgentClient | undefined,
  visible: boolean, { onOpened, onSetup, onStartChat }: CreationCallbacks): OwnerAgentCreationRequest | undefined {
  const pending = usePendingCreation(state => state.pending);
  if (!visible || !pending || pending.tabId !== tabId || !client?.setupChat) return undefined;
  return { onSetup, onStartChat, consume() {
    if (usePendingCreation.getState().pending !== pending) return false;
    usePendingCreation.setState({ pending: null });
    const current = useConnection.getState();
    if (!available() || current.status !== "signed-in" || current.api !== pending.api || current.userId !== pending.ownerId
      || current.runtimeSlot !== pending.runtimeSlot || current.authGeneration !== pending.authGeneration
      || useTabs.getState().activeTabId !== pending.tabId) return false;
    onOpened();
    return true;
  } };
}
