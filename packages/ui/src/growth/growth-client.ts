import {
  FreeCapacitySchema,
  GrowthErrorCodeSchema,
  MyWaitlistSchema,
  WaitlistEntrySchema,
  type FreeCapacity,
  type GrowthErrorCode,
  type MyWaitlist,
  type WaitlistEntry,
  type WaitlistJoinRequest,
} from "@matrix-os/contracts/growth";

/**
 * swarm-stub: `client.growth` from WS-2 (`packages/client/src/growth/**`).
 * Until WS-2's `@matrix-os/client` lands with platform transport, surfaces
 * build this fetch-based client. Every response is parsed with its contract,
 * errors become a stable `GrowthErrorCode`, and every call has a timeout.
 */

export class GrowthClientError extends Error {
  constructor(readonly code: GrowthErrorCode) {
    super(code);
    this.name = "GrowthClientError";
  }
}

export interface GrowthClient {
  getFreeCapacity(input?: { region?: string }): Promise<FreeCapacity>;
  joinWaitlist(input: WaitlistJoinRequest): Promise<WaitlistEntry>;
  getMyWaitlist(): Promise<MyWaitlist>;
  leaveWaitlist(input: { region: string }): Promise<void>;
}

export interface GrowthClientOptions {
  /** Platform origin; empty for same-origin. */
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  /** Bearer for non-cookie surfaces (Electron, CLI); omitted for same-origin cookie sessions. */
  getToken?: () => Promise<string | null>;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;

async function errorCode(response: Response): Promise<GrowthErrorCode> {
  try {
    const body = (await response.json()) as { code?: unknown };
    const parsed = GrowthErrorCodeSchema.safeParse(body?.code);
    return parsed.success ? parsed.data : "unavailable";
  } catch (error: unknown) {
    void error;
    return "unavailable";
  }
}

export function createGrowthClient(options: GrowthClientOptions = {}): GrowthClient {
  const doFetch = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const base = options.baseUrl ?? "";

  async function request(path: string, init: { method?: string; body?: unknown } = {}): Promise<Response> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (init.body !== undefined) headers["content-type"] = "application/json";
    const token = options.getToken ? await options.getToken() : null;
    if (token) headers.authorization = `Bearer ${token}`;
    let response: Response;
    try {
      response = await doFetch(`${base}${path}`, {
        method: init.method ?? "GET",
        headers,
        credentials: "same-origin",
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });
    } catch (error: unknown) {
      void error;
      throw new GrowthClientError("unavailable");
    }
    if (!response.ok) throw new GrowthClientError(await errorCode(response));
    return response;
  }

  async function parsed<T>(response: Response, schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }): Promise<T> {
    let json: unknown;
    try { json = await response.json(); } catch (error: unknown) {
      void error;
      throw new GrowthClientError("unavailable");
    }
    const result = schema.safeParse(json);
    if (!result.success) throw new GrowthClientError("unavailable");
    return result.data;
  }

  return {
    async getFreeCapacity(input = {}) {
      const query = input.region ? `?region=${encodeURIComponent(input.region)}` : "";
      return parsed(await request(`/api/growth/free-capacity${query}`), FreeCapacitySchema);
    },
    async joinWaitlist(input) {
      return parsed(await request("/api/growth/waitlist", { method: "POST", body: input }), WaitlistEntrySchema);
    },
    async getMyWaitlist() {
      return parsed(await request("/api/growth/waitlist/me"), MyWaitlistSchema);
    },
    async leaveWaitlist(input) {
      await request(`/api/growth/waitlist/me?region=${encodeURIComponent(input.region)}`, { method: "DELETE" });
    },
  };
}
