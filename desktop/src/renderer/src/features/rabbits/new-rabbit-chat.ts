import { toast } from "sonner";
import { create } from "zustand";
import type { ChatAgentClient, OwnerAgentCreationRequest } from "@matrix-os/ui";
import { studioComputerIdForSlot } from "@matrix-os/contracts/studio";
import type { ApiClient } from "../../lib/api";
import { useConnection } from "../../stores/connection";
import { useDesktopSurfaces } from "../../stores/desktop-surfaces";
import { useTabs } from "../../stores/tabs";
import { openChatIndex } from "../mission-control/navigation-roots";
import { activateStudioTab, useStudioTabsView } from "../studio/studio-actions";

type CreationIntent = {
  tabId: string;
  api: ApiClient;
  ownerId: string;
  runtimeSlot: string;
  authGeneration: number;
};

const usePendingCreation = create<{ pending: CreationIntent | null }>(() => ({ pending: null }));

export function openDesktopRabbitCreation(computerId?: string) {
  const { status, api, userId, runtimeSlot, authGeneration } = useConnection.getState();
  if (status !== "signed-in" || !api || !userId || (computerId && studioComputerIdForSlot(runtimeSlot) !== computerId)) {
    toast.error("Agent creation is unavailable on this computer.");
    return;
  }
  const tabId = openChatIndex();
  if (useStudioTabsView.getState().mounted) activateStudioTab(tabId);
  else useDesktopSurfaces.getState().activateSurface(tabId);
  usePendingCreation.setState({ pending: { tabId, api, ownerId: userId, runtimeSlot, authGeneration } });
}

export function useDesktopRabbitCreationRequest(tabId: string | undefined, client: ChatAgentClient | undefined,
  available: boolean, options: Omit<OwnerAgentCreationRequest, "consume"> & { onOpened(): void }): OwnerAgentCreationRequest | undefined {
  const pending = usePendingCreation(state => state.pending);
  if (!available || !pending || pending.tabId !== tabId || !client?.setupChat) return undefined;
  const { onOpened, onSetup, onStartChat } = options;
  return { onSetup, onStartChat, consume() {
    if (usePendingCreation.getState().pending !== pending) return false;
    usePendingCreation.setState({ pending: null });
    const current = useConnection.getState();
    if (current.status !== "signed-in" || current.api !== pending.api || current.userId !== pending.ownerId
      || current.runtimeSlot !== pending.runtimeSlot || current.authGeneration !== pending.authGeneration
      || useTabs.getState().activeTabId !== pending.tabId) return false;
    onOpened();
    return true;
  } };
}
