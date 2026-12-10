import type { z } from "zod/v4";
import {
  GuardianIncidentCursorSchema,
  GuardianIncidentsResponseSchema,
  GuardianMessageRequestSchema,
  GuardianMessageResponseSchema,
  GuardianOwnerIdSchema,
  GuardianStallRulesResponseSchema,
  GuardianUsersResponseSchema,
  type GuardianMessageStatus,
} from "@matrix-os/contracts/onboarding-guardian";

// Client for the platform's internal Guardian API (`/internal/guardian/*`).
// Every response is validated against the shared contracts before use.

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

export type PlatformClientErrorKind = "invalid_request" | "network" | "http" | "invalid_response";

/** Carries a kind and HTTP status only, never a response body or upstream message. */
export class PlatformClientError extends Error {
  constructor(readonly kind: PlatformClientErrorKind, readonly status?: number, options?: ErrorOptions) {
    super(status === undefined ? `platform request failed: ${kind}` : `platform request failed: ${kind} ${status}`, options);
    this.name = "PlatformClientError";
  }
}

export type GuardianUsersPage = z.infer<typeof GuardianUsersResponseSchema>;
export type GuardianIncidentsPage = z.infer<typeof GuardianIncidentsResponseSchema>;
export type GuardianStallRules = z.infer<typeof GuardianStallRulesResponseSchema>["rules"];
export type GuardianMessageInput = z.input<typeof GuardianMessageRequestSchema>;

export interface PlatformClient {
  listUsers(cursor: string | null): Promise<GuardianUsersPage>;
  stallRules(): Promise<GuardianStallRules>;
  incidentsAfter(cursor: string | null): Promise<GuardianIncidentsPage>;
  sendMessage(input: GuardianMessageInput): Promise<GuardianMessageStatus>;
}

export interface PlatformClientOptions {
  url: string;
  token: string;
  fetchImpl?: typeof fetch;
}

export function createPlatformClient(options: PlatformClientOptions): PlatformClient {
  const base = options.url.replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;

  async function request<T extends z.ZodType>(
    path: string,
    schema: T,
    init: { method?: "GET" | "POST"; query?: Record<string, string>; body?: unknown } = {},
  ): Promise<z.infer<T>> {
    const url = new URL(`${base}/internal/guardian/${path}`);
    for (const [key, value] of Object.entries(init.query ?? {})) url.searchParams.set(key, value);
    const headers: Record<string, string> = { authorization: `Bearer ${options.token}`, accept: "application/json" };
    if (init.body !== undefined) headers["content-type"] = "application/json";
    let response: Response;
    try {
      response = await fetchImpl(url.toString(), {
        method: init.method ?? "GET",
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err: unknown) {
      throw new PlatformClientError("network", undefined, { cause: err });
    }
    if (!response.ok) {
      await discardBody(response);
      throw new PlatformClientError("http", response.status);
    }
    let parsedJson: unknown;
    try {
      const text = await response.text();
      if (text.length > MAX_RESPONSE_BYTES) throw new PlatformClientError("invalid_response", response.status);
      parsedJson = JSON.parse(text);
    } catch (err: unknown) {
      if (err instanceof PlatformClientError) throw err;
      if (err instanceof SyntaxError) throw new PlatformClientError("invalid_response", response.status);
      throw new PlatformClientError("network", undefined, { cause: err });
    }
    const parsed = schema.safeParse(parsedJson);
    if (!parsed.success) throw new PlatformClientError("invalid_response", response.status);
    return parsed.data;
  }

  return {
    listUsers(cursor) {
      if (cursor !== null && !GuardianOwnerIdSchema.safeParse(cursor).success) {
        return Promise.reject(new PlatformClientError("invalid_request"));
      }
      return request("users", GuardianUsersResponseSchema, { query: cursor === null ? {} : { cursor } });
    },
    async stallRules() {
      return (await request("stall-rules", GuardianStallRulesResponseSchema)).rules;
    },
    incidentsAfter(cursor) {
      if (cursor !== null && !GuardianIncidentCursorSchema.safeParse(cursor).success) {
        return Promise.reject(new PlatformClientError("invalid_request"));
      }
      return request("incidents", GuardianIncidentsResponseSchema, { query: cursor === null ? {} : { after: cursor } });
    },
    async sendMessage(input) {
      const body = GuardianMessageRequestSchema.safeParse(input);
      if (!body.success) throw new PlatformClientError("invalid_request");
      return (await request("messages", GuardianMessageResponseSchema, { method: "POST", body: body.data })).status;
    },
  };
}

async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch (err: unknown) {
    console.error("[guardian] platform response discard failed:", err instanceof Error ? err.name : "unknown");
  }
}
