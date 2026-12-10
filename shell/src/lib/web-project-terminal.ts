import { z } from "zod/v4";
import { getGatewayUrl } from "@/lib/gateway";
import { terminalRefKey } from "@/components/terminal/terminal-session-id";
import { terminalSessionName } from "@/components/terminal/terminal-layout";

const REQUEST_TIMEOUT_MS = 10_000;

const ProjectsSchema = z.object({ projects: z.array(z.object({ id: z.string().min(1).max(160).optional(), slug: z.string().min(1).max(160) }).passthrough()).max(1_000) });
// The project's folder relative to home (GET /api/projects/:slug/files-location); never absolute, never escaping home.
const LocationSchema = z.object({
  path: z.string().min(1).max(4096).refine((path) => !path.startsWith("/") && !path.split("/").includes(".."), "Unsafe project folder"),
});
const EnsureSchema = z.object({ workspace: z.object({
  id: z.string().regex(/^tws_[0-9a-f]{32}$/),
  // The workspace's existing terminals, when listed: the new one is numbered past their names.
  tabs: z.array(z.object({ name: z.string().max(512) }).passthrough()).max(10_000).optional().catch(undefined),
}) });
const TabSchema = z.object({ tab: z.object({ id: z.string().regex(/^tt_[0-9a-f]{32}$/) }) });

export interface ProjectTerminalOptions {
  gatewayUrl?: string;
  fetchImpl?: typeof fetch;
}

async function readJson(fetchImpl: typeof fetch, url: string, init?: RequestInit): Promise<unknown> {
  const response = await fetchImpl(url, { ...init, headers: { Accept: "application/json", ...(init?.body ? { "Content-Type": "application/json" } : {}) }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`Request failed (${response.status})`);
  return response.json();
}

/**
 * Creates a terminal tab in a project's own workspace, started in the project's folder (L5.1/L5.2 New project on
 * Web), and returns its `workspaceId:tabId` ref. Null when the project or its folder is unknown or any step fails
 * (logged; the caller tells the owner): it never falls back to the home folder. Unscoped terminals stay in `main`.
 */
export async function createProjectTerminal(project: { slug: string; id?: string }, options: ProjectTerminalOptions = {}): Promise<string | null> {
  const gatewayUrl = options.gatewayUrl ?? getGatewayUrl();
  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    let projectId = project.id;
    if (!projectId) {
      const listed = ProjectsSchema.parse(await readJson(fetchImpl, `${gatewayUrl}/api/workspace/projects`));
      projectId = listed.projects.find((entry) => entry.slug === project.slug)?.id;
      if (!projectId) {
        console.warn("[studio] project terminal: project not found");
        return null;
      }
    }
    // A managed project's code lives in projects/<slug>/repo; the gateway names the folder for every project kind.
    const { path: cwd } = LocationSchema.parse(await readJson(fetchImpl, `${gatewayUrl}/api/projects/${encodeURIComponent(project.slug)}/files-location?projectId=${encodeURIComponent(projectId)}`));
    const { workspace } = EnsureSchema.parse(await readJson(fetchImpl, `${gatewayUrl}/api/terminal/workspaces/ensure`, { method: "POST", body: JSON.stringify({ projectId }) }));
    const { tab } = TabSchema.parse(await readJson(fetchImpl, `${gatewayUrl}/api/terminal/workspaces/${encodeURIComponent(workspace.id)}/tabs`, { method: "POST", body: JSON.stringify({ name: terminalSessionName("", cwd, workspace.tabs?.map((tab) => tab.name) ?? []), cwd }) }));
    return terminalRefKey({ workspaceId: workspace.id, tabId: tab.id });
  } catch (error: unknown) {
    console.warn("[studio] project terminal failed:", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}
