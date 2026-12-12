// Origin-scoped Authorization injection (FR-002/FR-003): the renderer never
// holds the credential; the trusted core attaches it at the network layer for
// the active gateway origin ONLY — and only on the renderer session. Embed
// partitions never get this hook (lesson L1: remote content can never ride the
// native principal).

import { CHAT_EXPECTED_TARGET_HEADER, MATRIX_BILLING_DEFAULT_PLAN_HEADER } from "@matrix-os/contracts";
import { SCHEDULE_CONTROL_HEADER } from "@matrix-os/contracts/schedules";
import { DESKTOP_DEV_RENDERER_HOST } from "../renderer-url";
import type { DesktopAnalyticsDetail } from "../../shared/desktop-analytics";
import { DESKTOP_REQUEST_SESSION_HEADER, desktopRequestSessionKey, type DesktopRequestSession } from "../../shared/request-session";
import { FIRST_RUN_FLAGS_MARKER, FIRST_RUN_FLAGS_PATH } from "../../shared/first-run-flags";

interface WebRequestLike {
  onBeforeSendHeaders(
    listener: (
      details: { url: string; method?: string; requestHeaders: Record<string, string>; webContentsId?: number },
      callback: (response: { requestHeaders: Record<string, string>; cancel?: boolean }) => void,
    ) => void,
  ): void;
  onHeadersReceived(
    listener: (
      details: {
        url: string;
        method: string;
        responseHeaders?: Record<string, string[]>;
        resourceType?: string;
      },
      callback: (response: { responseHeaders?: Record<string, string[]>; statusLine?: string }) => void,
    ) => void,
  ): void;
}

interface SessionLike {
  webRequest: WebRequestLike;
}

interface SupportAnalyticsSessionLike {
  webRequest: {
    onBeforeRequest(
      listener: (
        details: { url: string; method: string },
        callback: (response: Record<string, never>) => void,
      ) => void,
    ): void;
    onCompleted(
      listener: (details: { url: string; method: string; statusCode: number }) => void,
    ): void;
    onErrorOccurred(
      listener: (details: { url: string; method: string; error: string }) => void,
    ): void;
  };
}

const MATRIX_SUPPORT_REFERRER = "https://app.matrix-os.com/";

function normalizeWsScheme(url: URL): string {
  if (url.protocol === "ws:") return "http:";
  if (url.protocol === "wss:") return "https:";
  return url.protocol;
}

export function shouldInjectAuth(requestUrl: string, gatewayOrigin: string | null): boolean {
  if (!gatewayOrigin) return false;
  let request: URL;
  let gateway: URL;
  try {
    request = new URL(requestUrl);
    gateway = new URL(gatewayOrigin);
  } catch {
    return false;
  }
  return (
    normalizeWsScheme(request) === normalizeWsScheme(gateway) &&
    request.hostname === gateway.hostname &&
    request.port === gateway.port
  );
}

const SAFE_HTTP_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * D57: the SDK's event streams (`GET /api/v1/stream/<operation>`) are subscriptions the gateway
 * admits only from its shell, like a WebSocket. Only these reads take the gateway's Origin; the
 * caller has already checked the request is for the exact active gateway origin.
 */
const SDK_EVENT_STREAM_PATH = /^\/api\/v1\/stream\/[A-Za-z0-9._-]+$/;
function isSdkEventStream(request: URL, method: string | undefined): boolean {
  return (method ?? "GET").toUpperCase() === "GET" && SDK_EVENT_STREAM_PATH.test(request.pathname);
}

/**
 * A private self-hosted gateway refuses browser WebSocket upgrades and
 * state-changing HTTP requests whose Origin is not its own shell's, because its
 * ingress adds the owner's credentials to every request. The renderer's Origin
 * cannot pass that check: the packaged renderer is a file:// page (Origin
 * "null", which a sandboxed frame on any site can also send) and the dev
 * renderer is on localhost. So the trusted core, which already adds the bearer
 * to these requests, names the gateway itself as their Origin, as a native
 * client would. Reads (CORS still applies to them) and every other host keep
 * the renderer's Origin.
 */
export function setGatewayRequestOrigin(
  requestUrl: string,
  method: string | undefined,
  gatewayOrigin: string | null,
  headers: Record<string, string>,
): void {
  if (!shouldInjectAuth(requestUrl, gatewayOrigin)) return;
  const request = new URL(requestUrl);
  let origin: string;
  if (request.protocol === "ws:" || request.protocol === "wss:") {
    origin = `${request.protocol === "wss:" ? "https:" : "http:"}//${request.host}`;
  } else if (!SAFE_HTTP_METHODS.has((method ?? "GET").toUpperCase()) || isSdkEventStream(request, method)) {
    origin = request.origin;
  } else {
    return;
  }
  for (const name of Object.keys(headers)) {
    if (name.toLowerCase() === "origin") delete headers[name];
  }
  headers.Origin = origin;
}

function websocketOrigin(origin: string): string | null {
  try {
    const url = new URL(origin);
    if (url.protocol === "https:") url.protocol = "wss:";
    else if (url.protocol === "http:") url.protocol = "ws:";
    else return null;
    return url.origin;
  } catch {
    return null;
  }
}

function normalizedHttpOrigin(origin: string | null): string | null {
  if (!origin) return null;
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

function uniq(values: Array<string | null>): string[] {
  return Array.from(new Set(values.filter((value): value is string => Boolean(value))));
}

function isLocalDevRendererOrigin(origin: string): boolean {
  const normalized = normalizedHttpOrigin(origin);
  if (!normalized) return false;
  const url = new URL(normalized);
  return (
    (
      url.hostname === "localhost" ||
      url.hostname === "127.0.0.1" ||
      url.hostname === "[::1]" ||
      url.hostname === DESKTOP_DEV_RENDERER_HOST
    ) &&
    url.port.length > 0
  );
}

export function buildRendererCsp(gatewayOrigin: string | null, rendererOrigin: string): string {
  const gatewayHttpOrigin = normalizedHttpOrigin(gatewayOrigin);
  const rendererHttpOrigin = rendererOrigin === "null" ? null : normalizedHttpOrigin(rendererOrigin);
  const scriptSources = isLocalDevRendererOrigin(rendererOrigin) ? "'self' 'unsafe-inline'" : "'self'";
  const connectSources = uniq([
    "'self'",
    gatewayHttpOrigin,
    gatewayHttpOrigin ? websocketOrigin(gatewayHttpOrigin) : null,
    rendererHttpOrigin,
    rendererHttpOrigin ? websocketOrigin(rendererHttpOrigin) : null,
  ]).join(" ");

  return [
    "default-src 'self'",
    `script-src ${scriptSources}`,
    "style-src 'self' 'unsafe-inline'",
    `connect-src ${connectSources}`,
    "worker-src 'self' blob:",
    "font-src 'self' data:",
    // blob: renders same-renderer object URLs (authenticated file previews);
    // it cannot reference external content. An http (local dev) gateway serves
    // app icons too: allow exactly its origin, never http: at large (D59).
    `img-src ${uniq(["'self'", "data:", "blob:", "https:", gatewayHttpOrigin?.startsWith("http:") ? gatewayHttpOrigin : null]).join(" ")}`,
  ].join("; ");
}

const APP_LAUNCH_TOKEN_PATH = /^\/api\/apps\/[^/]+\/session-token$/;

/**
 * The main process's own request for an app launch token. It has no web
 * contents, so no page made it, and it goes without an Origin: the gateway
 * records a native app session only then.
 */
function isAppLaunchTokenRequest(requestUrl: string, method: string | undefined, gatewayOrigin: string | null): boolean {
  return shouldInjectAuth(requestUrl, gatewayOrigin)
    && (method ?? "GET").toUpperCase() === "POST"
    && APP_LAUNCH_TOKEN_PATH.test(new URL(requestUrl).pathname);
}

function deleteOrigin(headers: Record<string, string>): void {
  for (const name of Object.keys(headers)) {
    if (name.toLowerCase() === "origin") delete headers[name];
  }
}

function isAnonymousFirstRunRequest(url: string, method: string | undefined, gatewayOrigin: string | null): boolean {
  if (!shouldInjectAuth(url, gatewayOrigin) || !["POST", "OPTIONS"].includes((method ?? "GET").toUpperCase())) return false;
  const request = new URL(url); // shouldInjectAuth already parsed both origins.
  const markers = request.searchParams.getAll(FIRST_RUN_FLAGS_MARKER);
  const versions = request.searchParams.getAll("v");
  return ["http:", "https:"].includes(request.protocol) && request.pathname === FIRST_RUN_FLAGS_PATH
    && markers.length === 1 && markers[0] === "1" && versions.length === 1 && versions[0] === "2";
}

export function installHeaderInjection(
  rendererSession: SessionLike,
  getToken: () => string | null,
  getGatewayOrigin: () => string | null,
  rendererOrigin: string,
  getSession?: () => DesktopRequestSession | null,
): void {
  rendererSession.webRequest.onBeforeSendHeaders((details, callback) => {
    const gatewayOrigin = getGatewayOrigin();
    const scopeHeaders = Object.keys(details.requestHeaders).filter(key => key.toLowerCase() === DESKTOP_REQUEST_SESSION_HEADER.toLowerCase());
    if (scopeHeaders.length) {
      const requested = details.requestHeaders[scopeHeaders[0]!];
      for (const key of scopeHeaders) delete details.requestHeaders[key];
      const current = getSession?.();
      if (scopeHeaders.length !== 1 || !current || requested !== desktopRequestSessionKey(current) || !shouldInjectAuth(details.url, gatewayOrigin)) {
        callback({ cancel: true, requestHeaders: details.requestHeaders });
        return;
      }
    }
    // Device approval can install a bearer before the renderer receives the auth change. This
    // marked public read remains anonymous across that interval, including Chromium preflights.
    const anonymous = isAnonymousFirstRunRequest(details.url, details.method, gatewayOrigin);
    if (anonymous) {
      for (const name of Object.keys(details.requestHeaders)) {
        if (["authorization", "cookie"].includes(name.toLowerCase())) delete details.requestHeaders[name];
      }
    }
    const token = anonymous ? null : getToken();
    if (token && shouldInjectAuth(details.url, gatewayOrigin)) {
      details.requestHeaders["Authorization"] = `Bearer ${token}`;
    }
    if (details.webContentsId === undefined && isAppLaunchTokenRequest(details.url, details.method, gatewayOrigin)) {
      deleteOrigin(details.requestHeaders);
    } else {
      setGatewayRequestOrigin(details.url, details.method, gatewayOrigin, details.requestHeaders);
    }
    if (rendererOrigin === "null" && shouldInjectAuth(details.url, gatewayOrigin)) {
      // shouldInjectAuth has already parsed and validated this URL against the
      // active gateway origin, so constructing it here cannot fail.
      const request = new URL(details.url);
      if (
        (request.protocol === "http:" || request.protocol === "https:") &&
        request.pathname.startsWith("/relay/api/conversations/v1/widget/")
      ) {
        details.requestHeaders.Referer = MATRIX_SUPPORT_REFERRER;
      }
    }
    callback({ requestHeaders: details.requestHeaders });
  });
}

function isSupportMessagePost(
  details: { url: string; method: string },
  gatewayOrigin: string | null,
): boolean {
  if (details.method !== "POST" || !shouldInjectAuth(details.url, gatewayOrigin)) return false;
  try {
    return new URL(details.url).pathname === "/relay/api/conversations/v1/widget/message";
  } catch {
    return false;
  }
}

export function installSupportMessageAnalytics(
  rendererSession: SupportAnalyticsSessionLike,
  getGatewayOrigin: () => string | null,
  emit: (detail: DesktopAnalyticsDetail) => void,
): void {
  rendererSession.webRequest.onBeforeRequest((details, callback) => {
    if (isSupportMessagePost(details, getGatewayOrigin())) {
      emit({ name: "desktop_support_send_attempted" });
    }
    callback({});
  });
  rendererSession.webRequest.onCompleted((details) => {
    if (!isSupportMessagePost(details, getGatewayOrigin())) return;
    if (details.statusCode >= 200 && details.statusCode < 300) {
      emit({ name: "desktop_support_send_succeeded" });
      return;
    }
    const failureKind = details.statusCode >= 400 && details.statusCode < 500
      ? "client"
      : details.statusCode >= 500 && details.statusCode < 600
        ? "server"
        : "unknown";
    emit({ name: "desktop_support_send_failed", failureKind });
  });
  rendererSession.webRequest.onErrorOccurred((details) => {
    if (!isSupportMessagePost(details, getGatewayOrigin())) return;
    emit({ name: "desktop_support_send_failed", failureKind: "network" });
  });
}

// Direct collaboration requests the shared client sends to the platform relay:
// session, request signature and relay routing headers plus the conditional
// DELETE headers (`@matrix-os/contracts`).
const COLLABORATION_REQUEST_HEADERS = [
  "x-matrix-collaboration-session",
  "x-matrix-collaboration-request",
  "x-matrix-collaboration-runtime",
  "x-matrix-collaboration-owner-runtime",
  "x-matrix-client-request-id",
  "x-matrix-expected-revision",
  "x-matrix-expected-member-revision",
];
const SCHEDULE_ROUTINE_PATH = /\/api\/bot-routines(?:\/rt_[a-f0-9]{24}(?:\/control-for-computer)?)?$/;
const BOUND_CRON_READ_PATH = /\/api\/cron\/(?:for-computer|[A-Za-z0-9_-]{1,128}\/runs-for-computer)$/;

// The renderer (file:// in production, http://localhost in dev) is a different
// origin than the gateway, so its fetch() calls are cross-origin and the
// gateway does not send Access-Control-Allow-Origin for them. Since the trusted
// core owns the network layer, we inject CORS response headers for the gateway
// origin on the renderer session only — scoped to our own backend, never a
// server-side wildcard. Preflight OPTIONS are answered 200 so mutations pass.
export function installGatewayCors(
  rendererSession: SessionLike,
  getGatewayOrigin: () => string | null,
  rendererOrigin: string,
): void {
  rendererSession.webRequest.onHeadersReceived((details, callback) => {
    const gatewayOrigin = getGatewayOrigin();
    const isGatewayResponse = shouldInjectAuth(details.url, gatewayOrigin);
    const isRendererMainFrame = details.resourceType === "mainFrame" && (() => {
      try {
        return new URL(details.url).origin === rendererOrigin;
      } catch {
        return false;
      }
    })();

    if (!isGatewayResponse && !isRendererMainFrame) {
      callback({});
      return;
    }
    const responseHeaders: Record<string, string[]> = {};
    for (const [key, value] of Object.entries(details.responseHeaders ?? {})) {
      const lower = key.toLowerCase();
      if (
        lower !== "access-control-allow-origin" &&
        lower !== "access-control-allow-methods" &&
        lower !== "access-control-allow-headers" &&
        lower !== "access-control-allow-credentials" &&
        lower !== "content-security-policy"
      ) {
        responseHeaders[key] = value;
      }
    }
    if (isRendererMainFrame) {
      responseHeaders["Content-Security-Policy"] = [buildRendererCsp(gatewayOrigin, rendererOrigin)];
    }
    if (isGatewayResponse) {
      const { pathname } = new URL(details.url);
      const routines = SCHEDULE_ROUTINE_PATH.test(pathname);
      const schedules = routines || BOUND_CRON_READ_PATH.test(pathname);
      responseHeaders["Access-Control-Allow-Origin"] = [rendererOrigin];
      responseHeaders["Access-Control-Allow-Methods"] = ["GET, POST, PATCH, PUT, DELETE, OPTIONS"];
      responseHeaders["Access-Control-Allow-Headers"] = [
        [
          "Authorization, Content-Type, If-Match, x-runtime-slot, X-Matrix-Filename, X-Conversations-Token, X-Matrix-Chat-Metadata, X-Matrix-Chat-Import-Source, X-Matrix-Chat-Last-Reply, X-Matrix-Chat-Failure, X-Matrix-Chat-Protocol, Last-Event-ID",
          DESKTOP_REQUEST_SESSION_HEADER,
          MATRIX_BILLING_DEFAULT_PLAN_HEADER,
          ...COLLABORATION_REQUEST_HEADERS,
          ...(schedules ? [CHAT_EXPECTED_TARGET_HEADER] : []),
        ].join(", "),
      ];
      responseHeaders["Access-Control-Allow-Credentials"] = ["true"];
      if (routines) {
        const expose = Object.keys(responseHeaders).find((key) => key.toLowerCase() === "access-control-expose-headers")
          ?? "Access-Control-Expose-Headers";
        responseHeaders[expose] = [...(responseHeaders[expose] ?? []), SCHEDULE_CONTROL_HEADER];
      }
    }
    if (isGatewayResponse && details.method === "OPTIONS") {
      callback({ responseHeaders, statusLine: "HTTP/1.1 200 OK" });
      return;
    }
    callback({ responseHeaders });
  });
}
