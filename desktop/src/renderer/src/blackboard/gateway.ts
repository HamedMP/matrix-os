// How Electron Desktop reaches the blackboard's gateway routes (spec 2797 →
// Auth matrix: "the Electron desktop auth path"). The renderer never holds the
// credential: the trusted core adds the bearer, and the gateway's Origin, to
// every request and WebSocket upgrade for the active gateway origin
// (main/auth/header-injection.ts). A computer other than the primary one is
// chosen with `?runtime=`, which every blackboard request keeps.
import type { ApiClient } from "../lib/api";
import { gatewayHref } from "../../../../../shell/src/blackboard/host/gateway-href";

const PROBE_TIMEOUT_MS = 5_000;

/** The board's gateway URL: the origin, plus the runtime selector for any computer but the primary. */
export function blackboardGatewayUrl(baseUrl: string, runtimeSlot: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  return runtimeSlot === "primary" ? base : `${base}?runtime=${encodeURIComponent(runtimeSlot)}`;
}

/** `/ws/blackboard` on the same gateway; auth rides the upgrade's headers, never the URL. */
export function blackboardSocketUrl(gatewayUrl: string): string {
  return gatewayHref(gatewayUrl.replace(/^http(s?):\/\//, "ws$1://"), "/ws/blackboard");
}

/**
 * Whether the gateway's blackboard gate is open for this owner on this
 * computer. The gateway is the single source of truth (MATRIX_BLACKBOARD, the
 * `blackboard-shell` PostHog flag and preview runtimes); any failure reads as
 * closed.
 */
export async function probeBlackboard(api: ApiClient, signal?: AbortSignal): Promise<boolean> {
  try {
    await api.get("/api/blackboard/space", { cache: "no-store", omitErrorBody: true, timeoutMs: PROBE_TIMEOUT_MS, signal });
    return true;
  } catch (error) {
    console.warn("[blackboard] availability check failed:", error instanceof Error ? error.name : "unknown");
    return false;
  }
}
