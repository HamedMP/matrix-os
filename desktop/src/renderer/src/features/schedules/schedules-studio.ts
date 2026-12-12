import { registerSchedulesStudio } from "@matrix-os/ui/schedules";
import type { StudioHost } from "@matrix-os/ui/studio";
import { useConnection } from "../../stores/connection";
import { useTabs } from "../../stores/tabs";
import { useStudioTarget } from "../studio/studio-actions";

export function registerSchedulesDesktopStudio(host: StudioHost): () => void {
  return registerSchedulesStudio(host, {
    selectedComputerId: () => {
      const { selection } = useStudioTarget.getState();
      return selection === "all" ? `computer:${useConnection.getState().runtimeSlot}` : selection;
    },
    closeTab: (tabId) => useTabs.getState().closeTab(tabId),
  });
}
