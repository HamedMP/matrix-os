import { getGatewayUrl, getGatewayWs } from "./gateway";
import { isSelfHostedDocument } from "./self-host-mode";

const WS_AUTH_PATH = "/api/auth/ws-token";
const WS_TOKEN_REFRESH_SKEW_MS = 30_000;

let cachedToken: string | null = null;
let cachedExpiresAt = 0;
let cachedGatewayUrl: string | null = null;
let inflightTokenRequest: Promise<string | null> | null = null;
let inflightGatewayUrl: string | null = null;

interface WsTokenResponse {
  token?: unknown;
  expiresAt?: unknown;
}

export class WebSocketCredentialUnavailableError extends Error {
  constructor() {
    super("WebSocket credential unavailable");
    this.name = "WebSocketCredentialUnavailableError";
  }
}

function getCachedToken(gatewayUrl: string, now = Date.now()): string | null {
  if (!cachedToken || cachedGatewayUrl !== gatewayUrl) {
    return null;
  }
  if (cachedExpiresAt - WS_TOKEN_REFRESH_SKEW_MS <= now) {
    cachedToken = null;
    cachedExpiresAt = 0;
    cachedGatewayUrl = null;
    return null;
  }
  return cachedToken;
}

async function fetchWebSocketCredential(gatewayUrl: string, signal: AbortSignal) {
  const res = await fetch(`${gatewayUrl}${WS_AUTH_PATH}`, {
    credentials: "same-origin",
    signal: signal,
  });
  if (!res.ok) {
    return null;
  }
  const body = await res.json() as WsTokenResponse;
  if (typeof body.token !== "string" || typeof body.expiresAt !== "number") {
    return null;
  }
  return { token: body.token, expiresAt: body.expiresAt };
}

async function fetchWebSocketToken(gatewayUrl: string): Promise<string | null> {
  const body = await fetchWebSocketCredential(gatewayUrl, AbortSignal.timeout(10_000));
  if (!body) return null;
  cachedToken = body.token;
  cachedExpiresAt = body.expiresAt;
  cachedGatewayUrl = gatewayUrl;
  return body.token;
}

export async function getWebSocketAuthToken(): Promise<string | null> {
  const gatewayUrl = getGatewayUrl();
  const cached = getCachedToken(gatewayUrl);
  if (cached) {
    return cached;
  }
  if (!inflightTokenRequest || inflightGatewayUrl !== gatewayUrl) {
    inflightGatewayUrl = gatewayUrl;
    const request = fetchWebSocketToken(gatewayUrl).finally(() => {
      if (inflightTokenRequest === request) {
        inflightTokenRequest = null;
        inflightGatewayUrl = null;
      }
    });
    inflightTokenRequest = request;
  }
  return inflightTokenRequest;
}

function webSocketNeedsNoToken(): boolean {
  return isSelfHostedDocument()
    || (process.env.NEXT_PUBLIC_E2E_TEST_BYPASS === "1"
      && process.env.NEXT_PUBLIC_E2E_AUTHENTICATE_WS !== "1");
}

/** The short-lived token for a WebSocket query, or null when this page connects without one. */
export async function getWebSocketQueryToken(): Promise<string | null> {
  return webSocketNeedsNoToken() ? null : getWebSocketAuthToken();
}

export async function buildAuthenticatedWebSocketUrl(
  path: string,
  query?: Record<string, string | undefined>,
  options?: { requireToken?: boolean; gatewayUrl?: string; signal?: AbortSignal },
): Promise<string> {
  const gatewayUrl = new URL(options?.gatewayUrl ?? getGatewayWs());
  if (options?.gatewayUrl) gatewayUrl.protocol = gatewayUrl.protocol === "https:" ? "wss:" : "ws:";
  const explicitComputerPrefix = options?.gatewayUrl
    ? gatewayUrl.pathname.replace(/\/$/, "")
    : gatewayUrl.pathname.replace(/\/ws\/?$/, "");
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  gatewayUrl.pathname = `${explicitComputerPrefix}${normalizedPath}`;
  gatewayUrl.search = "";

  for (const [key, value] of Object.entries(query ?? {})) {
    if (typeof value === "string" && value.length > 0) {
      gatewayUrl.searchParams.set(key, value);
    }
  }

  if (webSocketNeedsNoToken()) return gatewayUrl.toString();

  // A client keyed to a session must never reuse a token cached for a previous owner.
  const token = options?.signal
    ? (await fetchWebSocketCredential(options.gatewayUrl ?? getGatewayUrl(),
      AbortSignal.any([options.signal, AbortSignal.timeout(10_000)])))?.token
    : await getWebSocketAuthToken();
  if (!token && options?.requireToken) {
    throw new WebSocketCredentialUnavailableError();
  }
  if (token) {
    gatewayUrl.searchParams.set("token", token);
  }

  return gatewayUrl.toString();
}

export function resetWebSocketAuthTokenCacheForTests(): void {
  cachedToken = null;
  cachedExpiresAt = 0;
  cachedGatewayUrl = null;
  inflightTokenRequest = null;
  inflightGatewayUrl = null;
}
