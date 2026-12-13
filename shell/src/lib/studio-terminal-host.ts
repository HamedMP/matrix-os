// Interim host adapter (D14 option B): swap to client.terminal.tabs.create/rename/delete/interrupt and
// terminal.workspaces.ensure when WS-1/WS-2 land them.
//
// Web Studio's terminal and project requests to this computer's gateway live here, outside the D14 view-import
// ratchet (scripts/review/check-view-imports.mjs). The list read stays native for now: `client.terminal.tabs.list()`
// projects tabs to ref/name/status and drops what the sidebar needs (revision for rename, incarnation, accessScope
// to hide Chat tabs, pinned, agent, cwd, updatedAt).
import { getGatewayUrl } from "@/lib/gateway";
import type { ComputerBinding } from "@matrix-os/ui/computers";
import type { TerminalTabUiStatePatch } from "@matrix-os/contracts";

/** The sidebar's inline New folder: the exclusive `/api/projects/mkdir` New project uses (web-new-project). */
export { createWebFolder as createStudioFolder } from "@/lib/web-new-project";

const API_TIMEOUT_MS = 10_000;

async function readGatewayResponse(path: string, binding?: ComputerBinding | null, signal?: AbortSignal): Promise<Response> {
  if (binding) return binding.request(path, { signal, timeoutMs: API_TIMEOUT_MS });
  const timeout = AbortSignal.timeout(API_TIMEOUT_MS);
  return fetch(`${getGatewayUrl()}${path}`, { headers: { Accept: "application/json" }, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
}

async function readGatewayJson(path: string, binding?: ComputerBinding | null, signal?: AbortSignal): Promise<unknown> {
  const response = await readGatewayResponse(path, binding, signal);
  if (!response.ok) throw new Error(`Request failed (${response.status})`);
  return response.json();
}

function tabUrl(workspaceId: string, tabId: string, suffix = ""): string {
  return `${getGatewayUrl()}/api/terminal/workspaces/${encodeURIComponent(workspaceId)}/tabs/${encodeURIComponent(tabId)}${suffix}`;
}

/**
 * `GET /api/terminal/workspaces?cwd=live`: the raw workspace list (parse with `webTerminalSessions`); throws on a failed
 * request. `cwd=live` (WS-1) adds each owner tab's incarnation-bound `currentFolder`; a gateway without it ignores it.
 */
export function readStudioTerminalWorkspaces(binding?: ComputerBinding | null, signal?: AbortSignal): Promise<unknown> {
  return readGatewayJson("/api/terminal/workspaces?cwd=live", binding, signal);
}

/** `GET /api/workspace/projects`: the raw project list (parse with `webProjects`); throws on a failed request. */
export function readStudioProjects(binding?: ComputerBinding | null, signal?: AbortSignal): Promise<unknown> {
  return readGatewayJson("/api/workspace/projects", binding, signal);
}

/** A read that is null when the route is absent (404: Herdr import off until MATRIX_HERDR_IMPORT=1); throws otherwise. */
async function readOptionalGatewayJson(path: string, binding?: ComputerBinding | null, signal?: AbortSignal): Promise<unknown> {
  const response = await readGatewayResponse(path, binding, signal);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Request failed (${response.status})`);
  return response.json();
}

/**
 * Herdr inventory for the sidebar's read-only Herdr group (parse with `parseSidebarHerdr`): discovered sessions
 * (`GET /api/terminal/herdr-import`) and adopted workspaces (`?scopes=herdr`). Either is null when unavailable; a
 * failed read is logged and null, so the sidebar never shows a Herdr error.
 */
export async function readStudioHerdrInventory(binding?: ComputerBinding | null, signal?: AbortSignal): Promise<{ discovered: unknown; adopted: unknown }> {
  const read = (path: string) => readOptionalGatewayJson(path, binding, signal).catch((error: unknown) => {
    if (signal?.aborted || binding?.signal.aborted) throw error;
    console.warn("[studio] Herdr inventory read failed:", error instanceof Error ? error.name : "UnknownError");
    return null;
  });
  const discovered = await read("/api/terminal/herdr-import");
  // No Herdr import here: skip the adopted list too (it would only repeat the plain workspaces).
  if (discovered === null) return { discovered: null, adopted: null };
  return { discovered, adopted: await read("/api/terminal/workspaces?scopes=herdr") };
}

/** `PATCH …/tabs/:tab` rename at `baseRevision`; throws when the gateway refuses it. */
export async function renameStudioTerminalTab(workspaceId: string, tabId: string, name: string, baseRevision: number): Promise<void> {
  const response = await fetch(tabUrl(workspaceId, tabId), {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, baseRevision }),
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Rename failed (${response.status})`);
}

/**
 * WS-1 Open logs: `GET …/tabs/:tab/logs?incarnation=…&lines=200` for an ended tab's exact incarnation; the raw JSON
 * (the Inbox validates it). Throws on a failed request.
 */
export async function readStudioTerminalLogs(workspaceId: string, tabId: string, incarnation: string, signal: AbortSignal): Promise<unknown> {
  const query = new URLSearchParams({ incarnation, lines: "200" });
  const response = await fetch(tabUrl(workspaceId, tabId, `/logs?${query}`), {
    headers: { Accept: "application/json" }, signal: AbortSignal.any([signal, AbortSignal.timeout(API_TIMEOUT_MS)]),
  });
  if (!response.ok) throw new Error(`Logs failed (${response.status})`);
  return response.json();
}

/**
 * WS-1 Restart: `POST …/tabs/:tab/restart {expectedIncarnation, requestId}`; the raw 201 body (`{ tab }`). The caller
 * keeps `requestId` for retries of the same restart. Throws on a failed request.
 */
export async function restartStudioTerminalTab(workspaceId: string, tabId: string, expectedIncarnation: string, requestId: string): Promise<unknown> {
  const response = await fetch(tabUrl(workspaceId, tabId, "/restart"), {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expectedIncarnation, requestId }),
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Restart failed (${response.status})`);
  return response.json();
}

/**
 * A tab action (`/interrupt`, `/ui-state`, or the tab itself) on `workspaceId:tabId`; true when the gateway accepts it.
 * Never throws: a malformed ref is false and a failed request is logged and false.
 */
export async function studioTerminalTabRequest(terminalRef: string, suffix: "" | "/interrupt" | "/ui-state", method: "POST" | "DELETE" | "PATCH", body?: object): Promise<boolean> {
  return (await studioTerminalTabResponse(terminalRef, suffix, method, body))?.ok ?? false;
}

export async function writeStudioPaneTheme(terminalRef: string, patch: TerminalTabUiStatePatch): Promise<"saved" | "conflict" | "unavailable"> {
  const response = await studioTerminalTabResponse(terminalRef, "/ui-state", "PATCH", patch);
  if (response?.ok) return "saved";
  return response?.status === 409 ? "conflict" : "unavailable";
}

async function studioTerminalTabResponse(terminalRef: string, suffix: "" | "/interrupt" | "/ui-state", method: "POST" | "DELETE" | "PATCH", body?: object): Promise<Response | undefined> {
  const [workspaceId, tabId] = terminalRef.split(":");
  if (!workspaceId || !tabId) return undefined;
  try {
    return await fetch(tabUrl(workspaceId, tabId, suffix), {
      method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : method === "POST" ? "{}" : undefined, signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
  } catch (error: unknown) {
    console.warn("[studio] terminal request failed:", error instanceof Error ? error.name : "UnknownError");
    return undefined;
  }
}

/** Edit the display name, never the project slug or filesystem path. */
export async function renameStudioProject(project: {slug: string; id?: string}, name: string, binding?: ComputerBinding | null) {
  const path = "/api/projects/" + encodeURIComponent(project.slug);
  const response = binding
    ? await binding.request(path, {method: "PATCH", body: {name}, timeoutMs: API_TIMEOUT_MS})
    : await fetch(getGatewayUrl()+path, {method: "PATCH", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({name}), signal: AbortSignal.timeout(API_TIMEOUT_MS)});
  if (!response.ok) throw new Error("Project update failed");
  const result = (await response.json())?.project;
  binding?.signal.throwIfAborted();
  if (result?.slug !== project.slug || result.id !== project.id || result.name !== name) throw new Error("Project changed");
}
