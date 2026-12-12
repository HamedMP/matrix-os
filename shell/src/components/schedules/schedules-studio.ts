import { registerSchedulesStudio } from "@matrix-os/ui/schedules";
import type { StudioHost } from "@matrix-os/ui/studio";
import { currentDocumentSlot } from "@/lib/agent-terminal-open";
import { useWindowManager } from "@/hooks/useWindowManager";

export function registerSchedulesWebStudio(host: StudioHost): () => void {
  return registerSchedulesStudio(host, {
    selectedComputerId: () => `computer:${currentDocumentSlot()}`,
    restoreInDocument: true,
    closeTab: (tabId) => useWindowManager.getState().closeWindow(tabId),
  });
}
