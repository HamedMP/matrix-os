import { createLiveScheduleClient, registerSchedulesStudio } from "@matrix-os/ui/schedules";
import { createLiveTaskClient } from "@matrix-os/ui/tasks";
import { createStudioScheduleGateway, createStudioTaskGateway } from "@matrix-os/client";
import type { StudioHost } from "@matrix-os/ui/studio";
import { useConnection } from "../../stores/connection";
import { useTabs } from "../../stores/tabs";
import { desktopAppearanceRequest } from "../terminal/desktop-account-appearance";

/** The desktop's authenticated ApiClient as a fetch-like request; 503 until a computer is connected. */
async function request(path: string, init?: RequestInit): Promise<Response> {
  const api = useConnection.getState().api;
  if (!api) return new Response(JSON.stringify({ error: "unavailable" }), { status: 503, headers: { "content-type": "application/json" } });
  return desktopAppearanceRequest(api)(path, {
    method: init?.method,
    body: typeof init?.body === "string" ? init.body : undefined,
    signal: init?.signal ?? undefined,
  });
}

/** Electron Desktop: Studio Schedules (3e.1–3e.4) and Tasks (3e.5) on the connected computer's real data. */
export function registerSchedulesDesktopStudio(host: StudioHost): () => void {
  return registerSchedulesStudio(host, {
    schedules: createLiveScheduleClient({
      gateway: createStudioScheduleGateway(request),
      computer: { computerId: "local", label: "Main computer", kind: "matrix", online: true, alwaysOn: true },
    }),
    tasks: createLiveTaskClient({ gateway: createStudioTaskGateway(request) }),
    closeTab: (tabId) => useTabs.getState().closeTab(tabId),
  });
}
