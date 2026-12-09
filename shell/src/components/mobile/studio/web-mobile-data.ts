import {
  Ws4ApprovalSchema,
  Ws4InboxItemSchema,
  Ws4InboxListSchema,
  SUMMARY_MAX_IN_FLIGHT,
  SpawnRequestSchema,
  SpawnResultSchema,
  createRequestLimiter,
  MAX_INBOX_ITEMS_PER_COMPUTER,
  computerIdOf,
  computerDisplayName,
  isWaitingWs4Item,
  decisionResultFromWs4,
  inboxItemFromWs4,
  mapWithConcurrency,
  revokeResultFromWs4,
  studioSessionsFromWorkspaces,
  type ApprovalDecisionRequest,
  type ApprovalDecisionResult,
  type ApprovalRevokeRequest,
  type ApprovalRevokeResult,
  type ComputerSummary,
  type InboxListResponse,
  type SpawnRequest,
  type StudioComputer,
} from "@matrix-os/contracts/mobile";
import { MatrixComputerListSchema, TerminalTabIdSchema, TerminalWorkspaceIdSchema } from "@matrix-os/contracts";

// swarm-stub: Web Mobile reads computers, terminals and the WS-4 inbox over the
// same endpoints as the Native adapter until WS-2 @matrix-os/client lands.

const API_TIMEOUT_MS = 10_000;

export class WebFeatureUnsupportedError extends Error {
  constructor() {
    super("Not available on this computer yet.");
    this.name = "WebFeatureUnsupportedError";
  }
}

async function getJson(url: string, fetchImpl: typeof fetch): Promise<unknown> {
  const response = await fetchImpl(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(API_TIMEOUT_MS) });
  if (response.status === 404) throw new WebFeatureUnsupportedError();
  if (!response.ok) throw new Error("Request failed");
  return response.json();
}

/**
 * Every computer of the signed-in account (platform `/api/auth/computers`);
 * a runtime without the platform list (self-hosted) falls back to this
 * computer only, and says so through `thisComputerOnly`.
 */
export async function listWebComputers(origin: string, gatewayUrl: string, fetchImpl: typeof fetch = fetch): Promise<{ computers: StudioComputer[]; thisComputerOnly: boolean }> {
  try {
    // include=owned: paired computers (a Mac) are part of the account's list too.
    const inventory = MatrixComputerListSchema.parse(await getJson(`${origin}/api/auth/computers?include=owned`, fetchImpl));
    return {
      thisComputerOnly: false,
      computers: inventory.items.map((item) => ({
        id: computerIdOf(item.handle, item.runtimeSlot),
        handle: item.handle,
        slot: item.runtimeSlot,
        label: computerDisplayName(item.label, item.kind),
        kind: item.kind,
        availability: item.availability,
        baseUrl: `${origin}${item.gatewayPath}`,
      })),
    };
  } catch (error: unknown) {
    // Only a runtime without the platform list (self-hosted) falls back; any other failure is an error to retry.
    if (!(error instanceof WebFeatureUnsupportedError)) throw error;
    console.warn("[web-mobile] no platform computer list; showing this computer only");
    return {
      thisComputerOnly: true,
      computers: [{ id: computerIdOf("self", "primary"), handle: "self", slot: "primary", label: "This computer", kind: "self_hosted", availability: "available", baseUrl: gatewayUrl }],
    };
  }
}

/** handle + slot of a gateway URL in any of its forms: /vm/<h>, /vm/<h>?runtime=<s>, /vm/<h>/~runtime/<s>. */
function computerOfUrl(value: string): { origin: string; handle: string | null; slot: string } | null {
  try {
    const url = new URL(value);
    const match = /^\/vm\/([^/]+)(?:\/~runtime\/([^/]+))?\/?$/.exec(url.pathname);
    if (!match) return { origin: url.origin, handle: null, slot: "primary" };
    return { origin: url.origin, handle: match[1] ?? null, slot: match[2] ?? url.searchParams.get("runtime") ?? "primary" };
  } catch (error: unknown) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

/** Whether `computer` is the one this page talks to (its terminals open here). */
export function isThisComputer(computer: Pick<StudioComputer, "baseUrl" | "kind">, gatewayUrl: string): boolean {
  if (computer.kind === "self_hosted") return true;
  const a = computerOfUrl(computer.baseUrl);
  const b = computerOfUrl(gatewayUrl);
  return Boolean(a && b && a.origin === b.origin && a.handle === b.handle && a.slot === b.slot);
}

function gatewayEndpoint(baseUrl: string, path: string, query: Record<string, string> = {}): string {
  const url = new URL(baseUrl);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}${path}`;
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return url.toString();
}

/**
 * M2.1 "+": a new terminal tab in this computer's main workspace, as Native
 * Mobile creates one. Returns its `workspace:tab` reference, or null when the
 * computer did not make one (the caller shows a generic error).
 */
export async function createWebTerminal(gatewayUrl: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const base = gatewayUrl.replace(/\/+$/, "");
  const post = (path: string, body: unknown) => fetchImpl(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  const ensured = await post("/api/terminal/workspaces/ensure", {});
  if (!ensured.ok) return null;
  const workspaceId = ((await ensured.json()) as { workspace?: { id?: unknown } } | null)?.workspace?.id;
  if (!TerminalWorkspaceIdSchema.safeParse(workspaceId).success) return null;
  const created = await post(`/api/terminal/workspaces/${workspaceId}/tabs`, { name: "Terminal", cwd: "projects" });
  if (!created.ok) return null;
  const tabId = ((await created.json()) as { tab?: { id?: unknown } } | null)?.tab?.id;
  return TerminalTabIdSchema.safeParse(tabId).success ? `${workspaceId as string}:${tabId as string}` : null;
}

/**
 * M2.11 / MB-S6: start an agent in a new tab on this computer through WS-4
 * `agents.spawn`, as Native does. Returns the new tab's `workspace:tab`
 * reference, or null when the node does not name one yet. A computer
 * without the agents API answers 404 (WebFeatureUnsupportedError).
 */
export async function spawnWebAgent(
  gatewayUrl: string,
  choice: { harness: SpawnRequest["harness"]; task: string; name: string; parentNodeId?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const request = SpawnRequestSchema.parse({
    target: "tab",
    harness: choice.harness,
    ...(choice.task ? { task: choice.task } : {}),
    name: choice.name,
    ...(choice.parentNodeId ? { parentNodeId: choice.parentNodeId } : {}),
    background: true,
    clientRequestId: globalThis.crypto.randomUUID(),
  });
  const response = await fetchImpl(`${gatewayUrl.replace(/\/+$/, "")}/api/agents/spawn`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  if (response.status === 404) throw new WebFeatureUnsupportedError();
  if (!response.ok) throw new Error("Request failed");
  const { node } = SpawnResultSchema.parse(await response.json());
  const workspaceId = (node as Record<string, unknown>).workspaceId;
  const tabId = (node as Record<string, unknown>).tabId;
  return TerminalWorkspaceIdSchema.safeParse(workspaceId).success && TerminalTabIdSchema.safeParse(tabId).success ? `${workspaceId as string}:${tabId as string}` : null;
}


/** Every background read of this page shares one limit, as Native Mobile does (6 in flight). */
const reads = createRequestLimiter(SUMMARY_MAX_IN_FLIGHT);

export async function readComputerSummary(computer: StudioComputer, fetchImpl: typeof fetch = fetch, now: () => number = Date.now): Promise<ComputerSummary> {
  const sessions = studioSessionsFromWorkspaces(computer.id, await reads(() => getJson(gatewayEndpoint(computer.baseUrl, "/api/terminal/workspaces"), fetchImpl)));
  return {
    computerId: computer.id,
    running: sessions.filter((session) => session.status === "working").length,
    needsYou: sessions.filter((session) => session.status === "needs_you").length,
    sessions,
    asOf: now(),
  };
}

/** Follows the inbox cursor up to the shared cap (Native Mobile does the same); a cut list keeps its cursor. */
export async function readInbox(computer: StudioComputer, fetchImpl: typeof fetch = fetch): Promise<InboxListResponse> {
  const raw: unknown[] = [];
  let cursor: string | null = null;
  do {
    const page = Ws4InboxListSchema.parse(await reads(() => getJson(gatewayEndpoint(computer.baseUrl, "/api/agents/inbox", cursor ? { limit: "100", cursor } : { limit: "100" }), fetchImpl)));
    raw.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== null && raw.length < MAX_INBOX_ITEMS_PER_COMPUTER);
  const list = { items: raw.slice(0, MAX_INBOX_ITEMS_PER_COMPUTER), nextCursor: cursor };
  const wires = list.items.map((item) => Ws4InboxItemSchema.safeParse(item)).flatMap((parsed) => (parsed.success && isWaitingWs4Item(parsed.data) ? [parsed.data] : []));
  const approvals = await mapWithConcurrency(wires, 4, async (wire) => {
    const id = wire.target.kind === "approval" ? wire.target.approvalId : undefined;
    if (!id) return null;
    // Each approval read takes its own slot on the page's shared limit.
    const body = await reads(() => getJson(gatewayEndpoint(computer.baseUrl, `/api/agents/approvals/${encodeURIComponent(id)}`), fetchImpl)) as { approval?: unknown };
    return Ws4ApprovalSchema.parse(body.approval);
  });
  const items = wires.flatMap((wire, index) => {
    const approval = approvals[index];
    const mapped = inboxItemFromWs4(wire, approval?.status === "fulfilled" ? approval.value : null);
    return mapped ? [mapped] : [];
  });
  return { items, nextCursor: list.nextCursor };
}

async function readBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch (error: unknown) {
    console.warn("[web-mobile] reply body unreadable", error instanceof Error ? error.name : typeof error);
    return null;
  }
}

export async function decideOnWeb(computer: StudioComputer, approvalId: string, request: ApprovalDecisionRequest, fetchImpl: typeof fetch = fetch): Promise<ApprovalDecisionResult> {
  const response = await fetchImpl(gatewayEndpoint(computer.baseUrl, `/api/agents/approvals/${encodeURIComponent(approvalId)}/decision`), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  if (response.status === 404) throw new WebFeatureUnsupportedError();
  if (!response.ok && response.status !== 409) throw new Error("Decision failed");
  return decisionResultFromWs4(response.status, await readBody(response), request.decision);
}

export async function revokeOnWeb(computer: StudioComputer, approvalId: string, request: ApprovalRevokeRequest, fetchImpl: typeof fetch = fetch): Promise<ApprovalRevokeResult> {
  const response = await fetchImpl(gatewayEndpoint(computer.baseUrl, `/api/agents/approvals/${encodeURIComponent(approvalId)}/revoke`), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  if (!response.ok && response.status !== 409) throw new Error("Undo failed");
  return revokeResultFromWs4(response.status, await readBody(response));
}
