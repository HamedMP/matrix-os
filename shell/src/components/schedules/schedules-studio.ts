import { createLiveScheduleClient, registerSchedulesStudio } from "@matrix-os/ui/schedules";
import { createLiveTaskClient } from "@matrix-os/ui/tasks";
import { createStudioScheduleGateway, createStudioTaskGateway } from "@matrix-os/client";
import type { StudioHost } from "@matrix-os/ui/studio";
import { getGatewayUrl } from "@/lib/gateway";
import { useWindowManager } from "@/hooks/useWindowManager";

const request = (path: string, init?: RequestInit) =>
  fetch(getGatewayUrl() + path, { ...init, cache: "no-store", redirect: "error", signal: init?.signal ?? AbortSignal.timeout(10_000) });

/** Web Desktop / Web Canvas: Studio Schedules (3e.1–3e.4) and Tasks (3e.5) on this computer's real data. */
export function registerSchedulesWebStudio(host: StudioHost): () => void {
  return registerSchedulesStudio(host, {
    schedules: createLiveScheduleClient({
      gateway: createStudioScheduleGateway(request),
      computer: { computerId: "local", label: "Main computer", kind: "matrix", online: true, alwaysOn: true },
    }),
    tasks: createLiveTaskClient({ gateway: createStudioTaskGateway(request) }),
    closeTab: (tabId) => useWindowManager.getState().closeWindow(tabId),
  });
}
