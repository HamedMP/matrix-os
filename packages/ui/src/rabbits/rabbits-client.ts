// swarm-stub: client.computer(slot).rabbits from WS-2 (@matrix-os/client). The integrator
// swaps this transport for the SDK; the namespace shape matches spec 2784 "SDK".
import {
  RabbitErrorBodySchema, RabbitGetResponseSchema, RabbitListResponseSchema,
  type RabbitErrorCode, type RabbitListResponse, type RabbitSummary,
} from "@matrix-os/contracts/rabbits";

export const RABBITS_REQUEST_TIMEOUT_MS = 5_000;

export class RabbitsClientError extends Error {
  constructor(readonly code: RabbitErrorCode | "network" | "timeout") {
    super(code);
    this.name = "RabbitsClientError";
  }
}

export interface RabbitsClient {
  list(query?: { cursor?: string; limit?: number; default?: boolean }, signal?: AbortSignal): Promise<RabbitListResponse>;
  get(rabbitId: string, signal?: AbortSignal): Promise<RabbitSummary>;
}

/** Sends a GET for a gateway path and resolves its parsed JSON body; throws RabbitsClientError. */
export type RabbitsTransport = (path: string, signal?: AbortSignal) => Promise<unknown>;

export function createRabbitsClient(options: {
  baseUrl?: string;
  fetch?: typeof fetch;
  headers?: () => Record<string, string>;
  timeoutMs?: number;
  /** A host transport (e.g. Electron's authenticated gateway client) instead of fetch. */
  transport?: RabbitsTransport;
} = {}): RabbitsClient {
  const fetchTransport: RabbitsTransport = async (path, signal) => {
    const timeout = AbortSignal.timeout(options.timeoutMs ?? RABBITS_REQUEST_TIMEOUT_MS);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response: Response;
    try {
      response = await (options.fetch ?? fetch)(`${options.baseUrl ?? ""}${path}`, {
        headers: { accept: "application/json", ...(options.headers?.() ?? {}) },
        credentials: "include",
        signal: combined,
      });
    } catch (error: unknown) {
      if (timeout.aborted) throw new RabbitsClientError("timeout");
      if (error instanceof DOMException && error.name === "AbortError") throw error;
      throw new RabbitsClientError("network");
    }
    const body: unknown = await response.json().catch((error: unknown) => {
      console.warn("[rabbits] response was not JSON", error instanceof Error ? error.name : "UnknownError");
      return null;
    });
    if (!response.ok) {
      const parsed = RabbitErrorBodySchema.safeParse(body);
      throw new RabbitsClientError(parsed.success ? parsed.data.code : "unavailable");
    }
    return body;
  };
  const request = options.transport ?? fetchTransport;
  return {
    async list(query = {}, signal) {
      const params = new URLSearchParams();
      if (query.cursor) params.set("cursor", query.cursor);
      if (query.limit) params.set("limit", String(query.limit));
      if (query.default) params.set("default", "true");
      const suffix = params.size ? `?${params}` : "";
      const parsed = RabbitListResponseSchema.safeParse(await request(`/api/rabbits${suffix}`, signal));
      if (!parsed.success) throw new RabbitsClientError("unavailable");
      return parsed.data;
    },
    async get(rabbitId, signal) {
      const parsed = RabbitGetResponseSchema.safeParse(await request(`/api/rabbits/${encodeURIComponent(rabbitId)}`, signal));
      if (!parsed.success) throw new RabbitsClientError("unavailable");
      return parsed.data.rabbit;
    },
  };
}
