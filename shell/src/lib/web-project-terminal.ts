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

/** A canonical home-relative folder ("" = home): no root, no ".", ".." or empty part. */
const SafeFolderSchema = z.string().max(4096).refine((path) => path === "" || (!path.startsWith("/") && path.split("/").every((part) => part !== "" && part !== "." && part !== "..")));

/**
 * The sidebar's inline create › Terminal (slice 1d): a terminal tab in this computer's `main` workspace, started in
 * `folder` (home-relative), named `name` or after the folder (numbered past the workspace's names). Returns its
 * `workspaceId:tabId`, or null when the folder is unsafe or any step fails (logged).
 */
export async function createFolderTerminal(input: { folder: string; name: string }, options: ProjectTerminalOptions = {}): Promise<string | null> {
  const gatewayUrl = options.gatewayUrl ?? getGatewayUrl();
  const fetchImpl = options.fetchImpl ?? fetch;
  const cwd = SafeFolderSchema.safeParse(input.folder);
  if (!cwd.success) {
    console.warn("[studio] folder terminal: unsafe folder");
    return null;
  }
  try {
    const { workspace } = EnsureSchema.parse(await readJson(fetchImpl, `${gatewayUrl}/api/terminal/workspaces/ensure`, { method: "POST", body: JSON.stringify({}) }));
    const name = input.name.trim().slice(0, 120) || terminalSessionName("", cwd.data, workspace.tabs?.map((tab) => tab.name) ?? []);
    const { tab } = TabSchema.parse(await readJson(fetchImpl, `${gatewayUrl}/api/terminal/workspaces/${encodeURIComponent(workspace.id)}/tabs`, { method: "POST", body: JSON.stringify({ name, cwd: cwd.data }) }));
    return terminalRefKey({ workspaceId: workspace.id, tabId: tab.id });
  } catch (error: unknown) {
    console.warn("[studio] folder terminal failed:", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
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
