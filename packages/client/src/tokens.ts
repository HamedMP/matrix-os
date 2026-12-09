import {
  ApiTokenListSchema, CreateApiTokenResponseSchema, PlatformTokenActivityPageSchema, PlatformTokenActivityQuerySchema,
  type ApiToken, type CreateApiTokenRequest, type PlatformTokenActivityPage,
} from "@matrix-os/contracts/public-api";
import { MatrixClientError } from "./errors.js";
import { callOperation } from "./namespaces.js";
import type { ClientTransport } from "./transport.js";
import type { ClientAuth } from "./transport-http.js";

const STATUS: Record<number, ConstructorParameters<typeof MatrixClientError>[0]> = {
  400: "invalid_request", 401: "unauthorized", 403: "denied", 404: "not_found", 413: "too_large", 429: "busy", 503: "unavailable",
};

/** Owner settings plus scoped list and revoke via the public platform API. */
export function createTokensNamespace(options: { platformUrl: string; auth: ClientAuth; platform: ClientTransport; fetch?: typeof fetch }) {
  const fetcher: typeof fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  async function request(path: string, init: RequestInit = {}): Promise<unknown> {
    const headers: Record<string, string> = { accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}) };
    if (options.auth.kind === "bearer") headers.authorization = `Bearer ${typeof options.auth.token === "string" ? options.auth.token : await options.auth.token()}`;
    let response: Response;
    try {
      response = await fetcher(`${options.platformUrl.replace(/\/+$/, "")}${path}`, {
        ...init, headers, credentials: options.auth.kind === "session" ? "include" : "omit", signal: AbortSignal.timeout(10_000),
      });
    } catch (error: unknown) {
      throw new MatrixClientError(error instanceof Error && error.name === "TimeoutError" ? "timeout" : "offline");
    }
    if (!response.ok) throw new MatrixClientError(STATUS[response.status] ?? "unavailable");
    return response.json().catch((error: unknown) => {
      throw new MatrixClientError("unavailable", { cause: error });
    });
  }
  return {
    /** One page of platform-side calls and routing denials for the owner. */
    async platformActivity(input: { tokenId?: string; before?: string; limit?: number } = {}): Promise<PlatformTokenActivityPage> {
      const query = PlatformTokenActivityQuerySchema.safeParse(input);
      if (!query.success) throw new MatrixClientError("invalid_request");
      const params = new URLSearchParams({ limit: String(query.data.limit) });
      if (query.data.tokenId) params.set("tokenId", query.data.tokenId);
      if (query.data.before) params.set("before", query.data.before);
      const parsed = PlatformTokenActivityPageSchema.safeParse(await request(`/api/tokens/activity?${params}`));
      if (!parsed.success) throw new MatrixClientError("unavailable");
      return parsed.data;
    },
    async list(): Promise<ApiToken[]> {
      if (options.auth.kind === "bearer") return (await callOperation(options.platform, "tokens.list", {})).items;
      const parsed = ApiTokenListSchema.safeParse(await request("/api/tokens"));
      if (!parsed.success) throw new MatrixClientError("unavailable");
      return parsed.data.items;
    },
    /** The secret is in the answer once; it is never shown again. */
    async create(input: CreateApiTokenRequest): Promise<{ token: ApiToken; secret: string }> {
      const parsed = CreateApiTokenResponseSchema.safeParse(await request("/api/tokens", { method: "POST", body: JSON.stringify(input) }));
      if (!parsed.success) throw new MatrixClientError("unavailable");
      return parsed.data;
    },
    async revoke(id: string): Promise<void> {
      if (options.auth.kind === "bearer") {
        await callOperation(options.platform, "tokens.revoke", { tokenId: id });
        return;
      }
      await request(`/api/tokens/${encodeURIComponent(id)}`, { method: "DELETE" });
    },
  };
}
export type TokensNamespace = ReturnType<typeof createTokensNamespace>;
