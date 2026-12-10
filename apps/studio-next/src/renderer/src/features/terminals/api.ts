import { z } from "zod/v4";
import { currentBearer } from "@/platform/client";
import { joinGatewayPath } from "@/platform/gateway-path";

/**
 * The computer's terminal workspace API (gateway `/api/terminal/workspaces`) for what the
 * SDK has no operation for yet: create, rename and end a terminal, and the full tab facts
 * (cwd, revision, agent). Streaming uses the SDK's `terminal.tab.attach`.
 * Every reply is parsed; errors never carry server text to the UI.
 */

const TIMEOUT_MS = 10_000;
const Id = (prefix: string) => z.string().regex(new RegExp(`^${prefix}_[0-9a-f]{32}$`));

export const WorkspaceTabSchema = z.object({
  id: Id("tt"),
  workspaceId: Id("tws"),
  name: z.string().max(512),
  cwd: z.string().max(4096).optional().default(""),
  status: z.string().max(32),
  revision: z.number().int().min(0),
  order: z.number().optional(),
  exitCode: z.number().int().nullable().optional(),
  createdAt: z.string().max(64).optional(),
  updatedAt: z.string().max(64).optional(),
  agent: z.object({ providerId: z.string().max(64) }).partial().optional(),
});
export type WorkspaceTab = z.infer<typeof WorkspaceTabSchema>;

export const WorkspaceSchema = z.object({
  id: Id("tws"),
  scope: z.enum(["main", "project"]).optional(),
  projectId: z.string().max(200).optional(),
  status: z.string().max(32),
  revision: z.number().int().min(0).optional(),
  tabs: z.array(WorkspaceTabSchema).max(10_000),
});
export type Workspace = z.infer<typeof WorkspaceSchema>;

const ListSchema = z.object({ workspaces: z.array(WorkspaceSchema).max(10_000) });
const TabReplySchema = z.object({ tab: WorkspaceTabSchema });

export class TerminalApiError extends Error {
  constructor(readonly status: number, readonly code: "rate_limited" | "not_found" | "conflict" | "unavailable" | "failed") {
    super(code);
  }
}

/** Where a computer's gateway answers, relative to this origin ("" = the computer this app is served from). */
export type ComputerBase = (slot: string) => Promise<string>;

async function request(base: string, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${await currentBearer()}`);
  if (init.body) headers.set("content-type", "application/json");
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  const url = base ? joinGatewayPath(base, `/api/terminal${path}`) : `/api/terminal${path}`;
  const response = await fetch(url, { ...init, headers, signal });
  if (!response.ok) {
    console.warn("[studio] terminal api", init.method ?? "GET", path.split("/").slice(0, 3).join("/"), response.status);
    const code = response.status === 429 ? "rate_limited" : response.status === 404 ? "not_found" : response.status === 409 ? "conflict"
      : response.status === 503 ? "unavailable" : "failed";
    throw new TerminalApiError(response.status, code);
  }
  return response;
}

export async function listWorkspaces(base: string): Promise<Workspace[]> {
  const response = await request(base, "/workspaces");
  return ListSchema.parse(await response.json()).workspaces;
}

export async function ensureWorkspace(base: string, projectId?: string): Promise<Workspace> {
  const response = await request(base, "/workspaces/ensure", { method: "POST", body: JSON.stringify(projectId ? { projectId } : {}) });
  return z.object({ workspace: WorkspaceSchema }).parse(await response.json()).workspace;
}

export async function createTab(base: string, workspaceId: string, input: { name: string; cwd: string; command?: string[] }): Promise<WorkspaceTab> {
  const response = await request(base, `/workspaces/${workspaceId}/tabs`, { method: "POST", body: JSON.stringify(input) });
  return TabReplySchema.parse(await response.json()).tab;
}

export async function renameTab(base: string, workspaceId: string, tabId: string, name: string, baseRevision: number): Promise<WorkspaceTab> {
  const response = await request(base, `/workspaces/${workspaceId}/tabs/${tabId}`, { method: "PATCH", body: JSON.stringify({ name, baseRevision }) });
  return TabReplySchema.parse(await response.json()).tab;
}

/** Herdr drag-to-reorder: the workspace's full tab order, guarded by the workspace revision. */
export async function reorderTabs(base: string, workspaceId: string, tabIds: readonly string[], baseRevision: number): Promise<Workspace> {
  const response = await request(base, `/workspaces/${workspaceId}/tabs/order`, { method: "PUT", body: JSON.stringify({ tabIds, baseRevision }) });
  return z.object({ workspace: WorkspaceSchema }).parse(await response.json()).workspace;
}

/** Ends the terminal (its program stops). */
export async function deleteTab(base: string, workspaceId: string, tabId: string): Promise<void> {
  await request(base, `/workspaces/${workspaceId}/tabs/${tabId}`, { method: "DELETE" });
}

/** Display names: the gateway's SafeDisplayString (1-120 printable characters). */
export function cleanName(value: string): string | null {
  // eslint-disable-next-line no-control-regex
  const name = value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 120);
  return name.length ? name : null;
}

const WORDS_A = ["amber", "brave", "calm", "clever", "lucid", "quiet", "spry", "vivid", "warm", "wild", "bright", "swift"];
const WORDS_B = ["comet", "falcon", "grove", "harbor", "maple", "meadow", "river", "summit", "tide", "cobalt", "cedar", "lark"];
/** Herdr-style generated names for new terminals ("warm-tide"). */
export function generatedName(random: () => number = Math.random): string {
  return `${WORDS_A[Math.floor(random() * WORDS_A.length)]}-${WORDS_B[Math.floor(random() * WORDS_B.length)]}`;
}

/**
 * A new terminal is named after the folder it starts in (Hamed 12:2x, Figma 95.7): "matrix-os",
 * then "matrix-os-2", "matrix-os-3" while those names are taken on that computer. A home or
 * unnamed folder falls back to a generated name.
 */
export function folderName(cwd: string, taken: Iterable<string>, fallback: () => string = generatedName): string {
  const base = cwd.replace(/\/+$/, "").split("/").pop() ?? "";
  const clean = cleanName(base === "~" ? "" : base)?.slice(0, 100);
  if (!clean) return fallback();
  const used = new Set(taken);
  if (!used.has(clean)) return clean;
  for (let n = 2; n < 1000; n += 1) if (!used.has(`${clean}-${n}`)) return `${clean}-${n}`;
  return fallback();
}

const DirectoryEntrySchema = z.object({
  ref: z.object({ workspaceId: Id("tws"), tabId: Id("tt") }),
  name: z.string().max(200),
  space: z.string().max(64),
  number: z.number().int().min(1).max(99_999),
  localAddress: z.string().max(80),
  status: z.string().max(16),
  cwd: z.string().max(4096),
  agent: z.string().max(80).optional(),
});
export type DirectoryEntry = z.infer<typeof DirectoryEntrySchema>;
const DirectoryPageSchema = z.object({ entries: z.array(DirectoryEntrySchema).max(200), nextCursor: z.string().max(8).nullable() });
const DIRECTORY_PAGES = 10;

/** Every terminal of a computer with its address (`<space>/<n>`), up to 2,000. */
export async function listDirectory(base: string): Promise<DirectoryEntry[]> {
  const entries: DirectoryEntry[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < DIRECTORY_PAGES; page += 1) {
    const response = await request(base, `/directory?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    const parsed = DirectoryPageSchema.parse(await response.json());
    entries.push(...parsed.entries);
    if (!parsed.nextCursor) break;
    cursor = parsed.nextCursor;
  }
  return entries;
}

const SearchHitSchema = z.object({
  entry: DirectoryEntrySchema,
  line: z.string().max(512),
});
const SearchResultSchema = z.object({ hits: z.array(SearchHitSchema).max(50), partial: z.boolean() });
export type SearchHit = z.infer<typeof SearchHitSchema>;

/** Literal search over a computer's terminal screens (`GET /api/terminal/search`). */
export async function searchScreens(base: string, q: string, computerSlug: string, signal?: AbortSignal): Promise<SearchHit[]> {
  const params = new URLSearchParams({ q: q.slice(0, 128), limit: "20", computer: computerSlug });
  const response = await request(base, `/search?${params}`, signal ? { signal } : {});
  return SearchResultSchema.parse(await response.json()).hits;
}
