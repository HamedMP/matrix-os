/**
 * WS-11 `team.*` client namespace (spec 2789 §8).
 *
 * swarm-stub: @matrix-os/client team namespace from WS-2 (`packages/client/src/team/**`).
 * Same method names as the spec so the integrator moves this file into the
 * client package unchanged. Renderers inject a transport: the shell uses
 * same-origin fetch, Electron its authenticated platform transport.
 */
import { TeamRosterPageSchema, type TeamRosterPage } from "@matrix-os/contracts";

export type TeamTransportMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface TeamTransportResponse {
  status: number;
  body: unknown;
}

export type TeamTransport = (method: TeamTransportMethod, path: string, body?: unknown) => Promise<TeamTransportResponse>;

/** Client-side failure kinds. Server text is never shown; each kind maps to fixed copy. */
export type TeamClientErrorKind = "unavailable" | "not_found" | "forbidden" | "conflict" | "invalid" | "unauthenticated" | "failed";

export class TeamClientError extends Error {
  constructor(readonly kind: TeamClientErrorKind) {
    super(kind);
    this.name = "TeamClientError";
  }
}

export const TEAM_REQUEST_TIMEOUT_MS = 10_000;
/** Largest team response a client reads (a 100-member page is far below this). */
export const TEAM_RESPONSE_MAX_BYTES = 1024 * 1024;

/** Reads at most `maxBytes`, cancelling the body beyond it (repo rule: every response buffer is capped). */
async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new TeamClientError("failed");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export function teamErrorKindForStatus(status: number): TeamClientErrorKind {
  if (status === 401) return "unauthenticated";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 413 || status === 422) return "invalid";
  if (status === 503) return "unavailable";
  return "failed";
}

/** Same-origin fetch transport with the platform session cookie and a 10 s timeout. */
export function createFetchTeamTransport(options: { baseUrl: string; fetchImpl?: typeof fetch; headers?: () => Promise<Record<string, string>> | Record<string, string> }): TeamTransport {
  return async (method, path, body) => {
    const url = new URL(path, options.baseUrl);
    const headers: Record<string, string> = { Accept: "application/json", ...(await options.headers?.()) };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await (options.fetchImpl ?? fetch)(url.href, {
      method,
      headers,
      credentials: "same-origin",
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(TEAM_REQUEST_TIMEOUT_MS),
    });
    let parsed: unknown = null;
    const text = await readBoundedText(response, TEAM_RESPONSE_MAX_BYTES);
    if (text) {
      try {
        parsed = JSON.parse(text) as unknown;
      } catch (error: unknown) {
        if (!(error instanceof SyntaxError)) throw error;
        parsed = null;
      }
    }
    return { status: response.status, body: parsed };
  };
}

async function call(transport: TeamTransport, method: TeamTransportMethod, path: string, body?: unknown): Promise<unknown> {
  let response: TeamTransportResponse;
  try {
    response = await transport(method, path, body);
  } catch (error: unknown) {
    console.warn("[team] request failed", error instanceof Error ? error.name : "UnknownError");
    throw new TeamClientError("failed");
  }
  if (response.status < 200 || response.status >= 300) throw new TeamClientError(teamErrorKindForStatus(response.status));
  return response.body;
}

export interface TeamClient {
  members: {
    remove(input: { organizationId: string; actorId: string; membershipId: string }): Promise<void>;
    list(input: { organizationId: string; cursor?: string; limit?: number }): Promise<TeamRosterPage>;
  };
}

export function createTeamClient(transport: TeamTransport): TeamClient {
  return {
    members: {
      async remove({ organizationId, actorId, membershipId }) {
        await call(transport, "POST", `/api/organizations/${encodeURIComponent(organizationId)}/team/members/${encodeURIComponent(actorId)}/remove`, { membershipId });
      },
      async list({ organizationId, cursor, limit }) {
        const query = new URLSearchParams();
        if (cursor) query.set("cursor", cursor);
        if (limit) query.set("limit", String(limit));
        const suffix = query.size > 0 ? `?${query.toString()}` : "";
        const body = await call(transport, "GET", `/api/organizations/${encodeURIComponent(organizationId)}/team${suffix}`);
        const parsed = TeamRosterPageSchema.safeParse(body);
        if (!parsed.success) throw new TeamClientError("failed");
        return parsed.data;
      },
    },
  };
}
