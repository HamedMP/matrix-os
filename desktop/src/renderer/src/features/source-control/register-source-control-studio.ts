import { z } from "zod/v4";
import { createStudioSourceControlGateway, type StudioRequest } from "@matrix-os/client";
import { studioComputerIdForSlot } from "@matrix-os/contracts/studio";
import { createGatewaySourceControlPort, openFolderSourceControlPort, registerPortsStatusSegment, registerSourceControlStudio } from "@matrix-os/ui";
import type { StudioHost } from "@matrix-os/ui/studio";
import { AppError } from "../../../../shared/app-error";
import { desktopAgentsInbox } from "../agents/shared";
import type { ApiClient } from "../../lib/api";
import { useConnection } from "../../stores/connection";
import { captureRuntimeGeneration, isCurrentRuntimeGeneration } from "../../stores/runtime-generation";
import { useBrowserNavigation } from "../../stores/browser-navigation";
import { useTabs } from "../../stores/tabs";

const READ_TIMEOUT_MS = 15_000;
/** The client's own signal bounds each call (up to 130 s for a commit with hooks); this is only a ceiling. */
const CEILING_MS = 140_000;

const ProjectsSchema = z.object({
  projects: z.array(z.object({ name: z.string().min(1).max(200), localPath: z.string().min(1).max(1024).optional(), archivedAt: z.string().max(64).nullish() }).passthrough()).max(1_000),
}).passthrough();

/** The selected computer's gateway (its session-bound client), as a fetch-style answer for the shared client. */
async function requestOn(api: ApiClient | null, path: string, init?: RequestInit): Promise<Response> {
  if (!api) return new Response(JSON.stringify({ error: "unavailable" }), { status: 503 });
  try {
    const body = init?.method === "POST"
      ? await api.post(path, JSON.parse(String(init.body ?? "{}")), { timeoutMs: CEILING_MS, signal: init.signal ?? undefined })
      : await api.get(path, { timeoutMs: CEILING_MS, signal: init?.signal ?? undefined, cache: "no-store" });
    return new Response(JSON.stringify(body), { status: 200 });
  } catch (error: unknown) {
    // The client keeps the gateway's safe error code in `detail`; the port maps it to fixed copy.
    if (error instanceof AppError) return new Response(JSON.stringify({ error: error.detail ?? "unavailable" }), { status: error.httpStatus ?? 503 });
    throw error;
  }
}

const request: StudioRequest = (path, init) => requestOn(useConnection.getState().api, path, init);
const gateway = createStudioSourceControlGateway(request);

export async function openDesktopFolderSourceControl(computerId: string, path: string, signal: AbortSignal) {
  const { api, runtimeSlot } = useConnection.getState();
  const slot = runtimeSlot ?? "primary";
  if (!api || computerId !== studioComputerIdForSlot(slot)) throw new Error("Source control is only available on the current Matrix computer");
  const generation = captureRuntimeGeneration();
  const scopedApi = api.forRuntime(slot);
  const folderGateway = createStudioSourceControlGateway((route, init) => {
    const current = useConnection.getState();
    const stillCurrent = current.api && (current.runtimeSlot ?? "primary") === slot && isCurrentRuntimeGeneration(generation);
    return requestOn(stillCurrent ? scopedApi : null, route, init);
  });
  return openFolderSourceControlPort(folderGateway, path, signal);
}

/** The selected computer's id as Studio names it. */
const selectedComputer = () => `computer:${useConnection.getState().runtimeSlot}`;

/**
 * Studio Source control on Electron Desktop (program D22): the right-panel Changes tab (Figma 83.7), the Source
 * control tab (3h.1) and ⌘K, behind studio_v2_chat, over the selected computer's real git routes (P1: never the
 * fixture). This computer (`local`) has no gateway git yet, so it and any other computer get no port. Idempotent.
 */
export function registerDesktopSourceControlStudio(host: StudioHost): void {
  registerSourceControlStudio(
    host,
    ({ computerId, projectPath }) => (projectPath && computerId === selectedComputer() ? createGatewaySourceControlPort({ gateway, project: projectPath }) : null),
    // 3h.4: diff-line comments are batched to this computer's live agents through the Agents inbox.
    { store: () => desktopAgentsInbox.store() },
    {
      listProjects: async (computerId) => {
        const api = useConnection.getState().api;
        if (!api || computerId !== selectedComputer()) return [];
        const parsed = ProjectsSchema.parse(await api.get("/api/workspace/projects", { timeoutMs: READ_TIMEOUT_MS }));
        return parsed.projects.flatMap((project) => (project.localPath && !project.archivedAt ? [{ name: project.name, path: project.localPath }] : []));
      },
      // The Review shelf's PR fact from the selected computer's gateway; This computer and others have none yet.
      loadPrFacts: (computerId, folders) => {
        const { api, runtimeSlot, authGeneration, userId, platformHost } = useConnection.getState();
        const slot = runtimeSlot ?? "primary";
        if (!api || computerId !== studioComputerIdForSlot(slot)) return null;
        const generation = captureRuntimeGeneration();
        const scoped = api.forSession({ runtimeSlot: slot, authGeneration });
        const prGateway = createStudioSourceControlGateway((route, init) => requestOn(scoped, route, init));
        return prGateway.prFacts(folders).then((facts) => {
          const current = useConnection.getState();
          return isCurrentRuntimeGeneration(generation) && current.api
            && (current.runtimeSlot ?? "primary") === slot && current.authGeneration === authGeneration
            && current.userId === userId && current.platformHost === platformHost
            ? facts : { facts: [] };
        });
      },
    },
  );
  // Figma 17.3 Ports on the selected computer. The globe opens the Browser at the port, routed through that
  // computer (the same hand-off as the Browser preview's ⌘↵).
  registerPortsStatusSegment({
    load: (_computerId, signal) => {
      const api = useConnection.getState().api;
      if (!api) return Promise.reject(new Error("Ports unavailable"));
      return api.get("/api/studio/ports", { signal, timeoutMs: 10_000, cache: "no-store" });
    },
    computer: () => ({ id: selectedComputer(), name: "Main computer" }),
    onOpenInBrowser: (url) => {
      if (useBrowserNavigation.getState().request(url) !== null) useTabs.getState().openTab({ kind: "browser", title: "Browser" });
    },
  });
}
