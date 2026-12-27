import { z } from "zod/v4";
import gateway from "../../../package.json" with { type: "json" };
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { GoogleWorkspaceOAuthError } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";

export const DISCORD_ORIGIN = "https://discord.com";
const apiBase = DISCORD_ORIGIN + "/api/v10";
const userAgent = `DiscordBot (https://matrix-os.com, ${gateway.version})`;
export const discordSnowflake = z.string().regex(/^[1-9]\d{0,19}$/);
export const discordToken = z.string().max(512).regex(/^[A-Za-z0-9._-]+$/);
const access = z.object({ error: z.string().max(64) });
const defaultResponseCap = 1024 * 1024;

export class DiscordConnectError extends Error {
  constructor(readonly status = 502, readonly headers?: Record<string, string>) {
    super("Integration unavailable");
  }
}

export function discordDeadline(caller?: AbortSignal) {
  const timeout = AbortSignal.timeout(10_000);
  return caller ? AbortSignal.any([caller, timeout]) : timeout;
}

export function createDiscordHttp(fetcher: typeof fetch, signal: AbortSignal) {
  async function send(path: string | URL, init: RequestInit) {
    signal.throwIfAborted();
    const url = path instanceof URL ? path : new URL(apiBase + path);
    if (url.origin !== DISCORD_ORIGIN || !url.pathname.startsWith("/api/v10/")) throw new DiscordConnectError();
    const headers = new Headers(init.headers);
    headers.set("User-Agent", userAgent);
    return withinIntegrationDeadline(() => fetcher(url.href, { ...init, headers, signal, redirect: "error" }), signal);
  }
  async function requireSuccess(response: Response, authorization?: string, readTokenError = false) {
    if (response.ok) return;
    if (readTokenError && response.status === 400) {
      const error = access.safeParse(await readGoogleWorkspaceJson(response, 8 * 1024, signal));
      if (error.success && error.data.error === "invalid_grant") throw new GoogleWorkspaceOAuthError("invalid_grant");
    } else {
      discardGoogleWorkspaceBody(response.body);
    }
    if (response.status === 401 && authorization?.startsWith("Bearer ")) {
      throw new GoogleWorkspaceOAuthError("invalid_grant");
    }
    const status = [400, 403, 404, 429].includes(response.status) ? response.status : 502;
    const retryAfter = response.headers.get("retry-after");
    throw new DiscordConnectError(status, status === 429 && retryAfter ? { "retry-after": retryAfter } : undefined);
  }
  return {
    async json(path: string | URL, authorization: string, maxBytes = defaultResponseCap) {
      const response = await send(path, { method: "GET", headers: { Authorization: authorization } });
      await requireSuccess(response, authorization);
      return readGoogleWorkspaceJson(response, maxBytes, signal);
    },
    async post(path: URL, authorization: string, data: unknown) {
      const response = await send(path, { method: "POST",
        headers: { Authorization: authorization, "Content-Type": "application/json" }, body: JSON.stringify(data) });
      await requireSuccess(response, authorization);
      try {
        return await readGoogleWorkspaceJson(response, defaultResponseCap, signal);
      } catch (error: unknown) {
        console.warn("[discord-connect] Completed message response unavailable", error instanceof Error ? error.name : "UnknownError");
        return undefined;
      }
    },
    async form(path: "/oauth2/token" | "/oauth2/token/revoke", authorization: string, body: URLSearchParams) {
      const response = await send(path, { method: "POST", headers: {
        Authorization: authorization, "Content-Type": "application/x-www-form-urlencoded",
      }, body });
      await requireSuccess(response, authorization, path === "/oauth2/token");
      if (path === "/oauth2/token/revoke") {
        discardGoogleWorkspaceBody(response.body);
        return undefined;
      }
      return readGoogleWorkspaceJson(response, 64 * 1024, signal);
    },
  };
}

export type DiscordHttp = ReturnType<typeof createDiscordHttp>;
