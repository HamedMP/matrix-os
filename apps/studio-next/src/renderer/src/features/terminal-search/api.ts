import type { MatrixClient } from "@matrix-os/client";
import { TerminalSearchResultSchema, type TerminalSearchResult } from "@matrix-os/contracts/terminal-search";
import { currentBearer } from "@/platform/client";
import { gatewayBase, joinGatewayPath } from "@/platform/gateway-path";

const TIMEOUT_MS = 8_000;

export interface OutputQuery { q: string; computer: string; since?: string; agentsOnly?: boolean }

/** One computer's literal search over its terminals' text (`GET /api/terminal/search`, owner-only, rate limited). */
export async function searchOutput(client: Pick<MatrixClient, "computers">, slot: string, query: OutputQuery, signal: AbortSignal): Promise<TerminalSearchResult> {
  const params = new URLSearchParams({ q: query.q.slice(0, 128), limit: "50", computer: query.computer });
  if (query.since) params.set("since", query.since);
  if (query.agentsOnly) params.set("agentsOnly", "true");
  const base = await gatewayBase(client, slot);
  const path = `/api/terminal/search?${params}`;
  const response = await fetch(base ? joinGatewayPath(base, path) : path, {
    headers: { authorization: `Bearer ${await currentBearer()}` },
    signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
  });
  if (!response.ok) throw new Error(`terminal search ${response.status}`);
  return TerminalSearchResultSchema.parse(await response.json());
}
