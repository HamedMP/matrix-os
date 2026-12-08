import {
  ApprovalDecisionResultSchema,
  ApprovalRevokeResultSchema,
  InboxListResponseSchema,
  computerIdOf,
  studioSessionsFromWorkspaces,
  type ApprovalDecisionRequest,
  type ApprovalDecisionResult,
  type ApprovalRevokeResult,
  type ComputerSummary,
  type InboxListResponse,
  type StudioComputer,
} from "@matrix-os/contracts/mobile";
import { MatrixComputerListSchema } from "@matrix-os/contracts";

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
    const inventory = MatrixComputerListSchema.parse(await getJson(`${origin}/api/auth/computers`, fetchImpl));
    return {
      thisComputerOnly: false,
      computers: inventory.items.map((item) => ({
        id: computerIdOf(item.handle, item.runtimeSlot),
        handle: item.handle,
        slot: item.runtimeSlot,
        label: item.label,
        kind: item.kind,
        availability: item.availability,
        baseUrl: `${origin}${item.gatewayPath}`,
      })),
    };
  } catch (error: unknown) {
    console.warn("[web-mobile] computer list unavailable; showing this computer only", error instanceof Error ? error.name : typeof error);
    return {
      thisComputerOnly: true,
      computers: [{ id: computerIdOf("self", "primary"), handle: "self", slot: "primary", label: "This computer", kind: "self_hosted", availability: "available", baseUrl: gatewayUrl }],
    };
  }
}

function gatewayEndpoint(baseUrl: string, path: string): string {
  const url = new URL(baseUrl);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}${path}`;
  return url.toString();
}

export async function readComputerSummary(computer: StudioComputer, fetchImpl: typeof fetch = fetch, now: () => number = Date.now): Promise<ComputerSummary> {
  const sessions = studioSessionsFromWorkspaces(computer.id, await getJson(gatewayEndpoint(computer.baseUrl, "/api/terminal/workspaces"), fetchImpl));
  return {
    computerId: computer.id,
    running: sessions.filter((session) => session.status === "working").length,
    needsYou: sessions.filter((session) => session.status === "needs_you").length,
    sessions,
    asOf: now(),
  };
}

export async function readInbox(computer: StudioComputer, fetchImpl: typeof fetch = fetch): Promise<InboxListResponse> {
  return InboxListResponseSchema.parse(await getJson(gatewayEndpoint(computer.baseUrl, "/api/agents/inbox?limit=100"), fetchImpl));
}

export async function decideOnWeb(computer: StudioComputer, approvalId: string, request: ApprovalDecisionRequest, fetchImpl: typeof fetch = fetch): Promise<ApprovalDecisionResult> {
  const response = await fetchImpl(gatewayEndpoint(computer.baseUrl, `/api/agents/approvals/${encodeURIComponent(approvalId)}/decision`), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  if (response.status === 404) throw new WebFeatureUnsupportedError();
  if (response.status === 409) {
    const parsed = ApprovalDecisionResultSchema.safeParse(await response.json().catch((error: unknown) => {
      console.warn("[web-mobile] stale decision body unreadable", error instanceof Error ? error.name : typeof error);
      return null;
    }));
    return parsed.success ? parsed.data : { outcome: "stale" };
  }
  if (!response.ok) throw new Error("Decision failed");
  return ApprovalDecisionResultSchema.parse(await response.json());
}

export async function revokeOnWeb(computer: StudioComputer, approvalId: string, decisionId: string, fetchImpl: typeof fetch = fetch): Promise<ApprovalRevokeResult> {
  const response = await fetchImpl(gatewayEndpoint(computer.baseUrl, `/api/agents/approvals/${encodeURIComponent(approvalId)}/revoke`), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ decisionId }),
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  if (response.status === 409) return { outcome: "conflict" };
  if (!response.ok) throw new Error("Undo failed");
  return ApprovalRevokeResultSchema.parse(await response.json());
}
