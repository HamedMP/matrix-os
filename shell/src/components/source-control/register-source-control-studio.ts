import { createStudioSourceControlGateway, type StudioRequest } from "@matrix-os/client";
import { createGatewaySourceControlPort, openFolderSourceControlPort, registerPortsStatusSegment, registerSourceControlStudio } from "@matrix-os/ui";
import type { StudioHost } from "@matrix-os/ui/studio";
import { webAgentsInbox } from "@/components/agents/shared";
import { webProjects } from "@/components/studio/web-studio-terminals";
import { getGatewayUrl } from "@/lib/gateway";

const PROJECTS_TIMEOUT_MS = 15_000;

/** This page's gateway with the owner's session cookie; the client's call sets the timeout signal. */
const request: StudioRequest = (path, init) => fetch(`${getGatewayUrl()}${path}`, {
  ...init,
  credentials: "include",
  cache: "no-store",
  signal: init?.signal ?? AbortSignal.timeout(PROJECTS_TIMEOUT_MS),
});
const gateway = createStudioSourceControlGateway(request);

export function openWebFolderSourceControl(path: string, signal: AbortSignal) {
  return openFolderSourceControlPort(gateway, path, signal);
}

async function listProjects(): Promise<Array<{ name: string; path: string }>> {
  const response = await request("/api/workspace/projects");
  if (!response.ok) throw new Error(`Projects unavailable (${response.status})`);
  return webProjects(await response.json()).flatMap((project) => (project.localPath && !project.archivedAt ? [{ name: project.name, path: project.localPath }] : []));
}

/**
 * Studio Source control on Web (program D22): the right-panel Changes tab (Figma 83.7), the Source control tab
 * (3h.1) and ⌘K, behind studio_v2_chat, over the real git routes of the computer this page is served by
 * (P1: never the fixture). Web Studio only names that computer (`computer:<slot>`); any other gets no port.
 * Idempotent.
 */
export function registerWebSourceControlStudio(host: StudioHost): void {
  registerSourceControlStudio(
    host,
    ({ computerId, projectPath }) => (projectPath && computerId.startsWith("computer:") ? createGatewaySourceControlPort({ gateway, project: projectPath }) : null),
    // 3h.4: diff-line comments are batched to this computer's live agents through the Agents inbox.
    { store: () => webAgentsInbox.store() },
    {
      listProjects: (computerId) => (computerId.startsWith("computer:") ? listProjects() : Promise.resolve([])),
      // The Review shelf's PR fact: only this page's computer has a gateway here.
      loadPrFacts: (computerId, folders) => {
        // Web Studio aliases its document computer to computer:primary on every runtime.
        if (computerId !== "computer:primary") return null;
        const url = getGatewayUrl();
        return gateway.prFacts(folders).then((facts) => (getGatewayUrl() === url ? facts : { facts: [] }));
      },
    },
  );
  // Figma 17.3 Ports for the page's computer. Web has no "open in a Browser tab at this URL" hand-off yet, and
  // localhost on that computer is not the viewer's machine, so the popover offers Copy link only.
  registerPortsStatusSegment({
    load: async (_computerId, signal) => {
      const response = await fetch(`${getGatewayUrl()}/api/studio/ports`, {
        credentials: "include", cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      });
      if (!response.ok) throw new Error(`Ports unavailable (${response.status})`);
      return response.json();
    },
    computer: () => ({ id: "computer:primary", name: "Main computer" }),
  });
}
