import { ROUTINE_CLI_EXECUTION_PATH } from "@matrix-os/contracts/routine-cli";
import { createHmac, timingSafeEqual } from "node:crypto";
import { isDirectLoopbackCaller, isLocalTerminalAgentRoute, isTerminalTabTokenRoute, markVerifiedLocalTerminal } from "./terminal-agent/local-token.js";
import { markVerifiedAgentTerminal, TERMINAL_TAB_TOKEN_PREFIX, type TerminalTabCredentials } from "./terminal-agent/tab-credential.js";
import type { Context, MiddlewareHandler } from "hono";
import {
  PREVIEW_TERMINAL_ACCESS_HEADER,
  PREVIEW_TERMINAL_OWNER_CONTEXT_KEY,
  verifyPreviewTerminalAccess,
} from "./preview-terminal-access.js";
import { createRateLimiter } from "./security/rate-limiter.js";
import { resolveHermesIntegrationCapability } from "./chat/hermes-integration-capability.js";
import { MATRIX_MCP_RUN_CONTEXT_KEY, type MatrixMcpRunContext } from "./chat/matrix-mcp-launch.js";
import {
  looksLikeJwt,
  readJwtKeyConfig,
  validateSyncJwt,
} from "./auth-jwt.js";
import { API_TOKEN_CLAIMS_CONTEXT_KEY, isApiAccessTokenCandidate, readApiJwtKeyConfig, verifyApiAccessJwt } from "./public-api/token-auth.js";
import {
  AUTH_CONTEXT_READY_CONTEXT_KEY,
  InvalidRequestPrincipalError,
  JWT_CLAIMS_CONTEXT_KEY,
  MissingRequestPrincipalError,
  SAFE_PRINCIPAL_USER_ID,
  markAuthContextReady,
  markDelegatedRunPrincipal,
  markVerifiedHumanDevice,
  markVerifiedRuntimeBearer,
  requireRequestPrincipal,
  setPlatformVerifiedPrincipal,
} from "./request-principal.js";

export { AUTH_CONTEXT_READY_CONTEXT_KEY, JWT_CLAIMS_CONTEXT_KEY, markAuthContextReady };

export class MissingSyncUserIdentityError extends Error {
  constructor() {
    super("Missing authenticated sync user identity");
    this.name = "MissingSyncUserIdentityError";
  }
}

/**
 * Compatibility resolver for older sync call sites that still need only the
 * user id string. New protected routes should use request-principal helpers
 * directly so they preserve source and typed failure information.
 *
 * Do not add new route-handler calls to this wrapper; keep it only as a
 * migration target for remaining legacy compatibility.
 */
export function getUserIdFromContext(c: Context): string {
  const configuredUserId = process.env.MATRIX_USER_ID ?? process.env.MATRIX_HANDLE;
  try {
    return requireRequestPrincipal(c, {
      configuredUserId,
      isTrustedSingleUserGateway: Boolean(configuredUserId),
      requireAuthContextReady: false,
    }).userId;
  } catch (err: unknown) {
    if (err instanceof MissingRequestPrincipalError || err instanceof InvalidRequestPrincipalError) {
      console.error("[auth] Missing or invalid request principal for legacy user id compatibility");
      throw new MissingSyncUserIdentityError();
    }
    throw err;
  }
}

async function nextWithReady(c: Context, next: () => Promise<void>): Promise<void> {
  markAuthContextReady(c);
  await next();
}

function unauthorized(c: Context) {
  markAuthContextReady(c);
  return c.json({ error: "Unauthorized" }, 401);
}

function tooManyRequests(c: Context) {
  markAuthContextReady(c);
  return c.json({ error: "Too many requests" }, 429);
}

// /api/mobile/actions authenticates in its handler by single-use action token plus device proof (spec 2794 §6).
const PUBLIC_PATHS = [
  "/api/internal/assigned-computers/desktop-move", // Exact route verifies the platform signature and destination.
  "/health", "/api/integrations/available", "/api/mobile/actions"];
const PUBLIC_PREFIXES = [
  "/icons/",
  "/files/system/icons/",
];
// Paths that are authenticated by app-session cookie (HMAC-signed per-slug
// cookie) rather than bearer token. authMiddleware exempts these by calling
// next() without setting a principal. The app-session middleware (mounted
// separately on this prefix) is the single verifier for these requests.
// Single prefix -- no /files/apps/ entry because iframe navigation uses
// /apps/:slug/* after spec 063.
const APP_IFRAME_PREFIXES = ["/apps/"];
// Paths that authenticate by HMAC signature rather than bearer token.
// They bypass bearer auth but MUST still pass through a rate limiter --
// HMAC verification is not cheap enough to absorb a flood, and invalid
// signatures should throttle the source IP just like invalid bearer
// tokens do. Integrations webhook and voice webhooks live here.
const HMAC_WEBHOOK_PREFIXES = [
  "/api/integrations/webhook/",
  "/api/internal/slack/",
];
// These endpoints own bearer validation in their route handlers because they
// use service-specific tokens instead of the user/session MATRIX_AUTH_TOKEN.
const ROUTE_SCOPED_BEARER_PATHS = [
  "/api/internal/upgrade",
  "/api/internal/platform-speech/config",
  "/api/internal/platform-funded-ai/config",
  // Spec 2773 K4: the platform pushes revoked token ids; the route checks the machine token.
  "/api/internal/api-tokens/revoked",
];
const ROUTE_SCOPED_SIGNATURE_PATHS = [
  "/api/internal/terminal-acceptance/run",
];
const COLLABORATION_HTTP_PREFIX = "/api/collaboration/";
const COLLABORATION_OWNER_BEARER_PATH =
  /^\/api\/collaboration\/apps\/[A-Za-z0-9_-]{1,256}\/(?:readiness(?:\/(?:check|registration))?|owner-bridge|share(?:\/preflight)?)$/;
const COLLABORATION_WEBSOCKET_PATH =
  /^\/ws\/collaboration\/(?:direct\/)?scopes\/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/(?:events|terminal)$/;
const MESSAGE_APPSERVICE_PREFIX = "/api/messages/appservice/";
const MESSAGE_HERMES_REPLY_PATH = /^\/api\/messages\/conversations\/[^/]+\/reply$/;
const WS_QUERY_TOKEN_PATHS = [
  "/ws/chats/events",
  "/ws/notifications",
  "/ws",
  "/ws/voice/session",
  "/ws/terminal/tab",
  "/ws/browser/route",
  "/ws/terminal/herdr",
  "/ws/terminal/herdr-import",
  "/ws/terminal/events",
  "/ws/app-os",
  "/ws/agents/stream",
  "/ws/onboarding",
];
const WS_QUERY_TOKEN_PATH_PATTERNS = [
  /^\/api\/canvases\/[^/]+\/ws$/,
  /^\/ws\/coding-agents\/thread\/thread_[A-Za-z0-9_-]+$/,
  // Spec 2787 browser-use live view; the route also requires a single-use view ticket.
  /^\/ws\/browser\/runs\/[A-Za-z0-9_-]{1,128}\/view$/,
];

// Constant-time string compare. Previously, the length-mismatch branch ran
// timingSafeEqual(bufB, bufB) as a dummy call -- but the work done in
// timingSafeEqual is proportional to bufB.length, not bufA.length. An
// attacker varying the submitted token length could time-distinguish the
// "wrong length" branch from the "right length, wrong content" branch,
// leaking a 1-bit length oracle that gradually reveals the correct token
// length over many probes. Pad both sides to the same max length so
// timingSafeEqual always does the same amount of work, then require the
// original lengths to match so a correct prefix plus trailing garbage fails.
function timingSafeCompare(a: string, b: string): boolean {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  const maxLen = Math.max(aBuf.length, bBuf.length);
  const paddedA = Buffer.alloc(maxLen);
  const paddedB = Buffer.alloc(maxLen);
  aBuf.copy(paddedA);
  bBuf.copy(paddedB);
  const equal = timingSafeEqual(paddedA, paddedB);
  return aBuf.length === bBuf.length && equal;
}

function readPlatformVerifiedUserId(c: Context, token: string): string | undefined {
  const userId = c.req.header("x-platform-user-id");
  const proof = c.req.header("x-platform-verified");
  if (!userId || !proof || !SAFE_PRINCIPAL_USER_ID.test(userId)) return undefined;
  const expected = createHmac("sha256", token).update(userId).digest("hex");
  return timingSafeCompare(proof, expected) ? userId : undefined;
}

const HUMAN_DEVICE_PROOF_PATTERN = /^(matrix-os-desktop|matrix-os-macos)\.([0-9]+)\.([a-f0-9]{64})$/;

function verifyPlatformHumanDeviceProof(c: Context, token: string, userId: string): boolean {
  const match = HUMAN_DEVICE_PROOF_PATTERN.exec(c.req.header("x-matrix-verified-human-device") ?? "");
  if (!match) return false;
  const [, client, expiresAt, proof] = match;
  const expiry = Number(expiresAt);
  if (!Number.isSafeInteger(expiry) || expiry <= Math.floor(Date.now() / 1000)) return false;
  const expected = createHmac("sha256", token)
    .update(`matrix-human-device:v1\0${userId}\0${client}\0${expiresAt}`)
    .digest("hex");
  return timingSafeCompare(proof, expected);
}

function isPreviewOwnerApiPath(path: string, webSocket: boolean): boolean {
  try {
    const decoded = decodeURIComponent(path);
    return !decoded.startsWith("/api/internal") && (decoded.startsWith("/api/") || webSocket);
  } catch (error: unknown) {
    if (!(error instanceof URIError)) throw error;
    return false;
  }
}

function isPreviewTerminalPath(path: string): boolean {
  return path.startsWith("/api/terminal/") || path === "/ws/terminal/tab" || path === "/ws/terminal/events";
}

export function readPreviewTerminalOwner(c: Pick<Context, "get">): string | undefined {
  return c.get(PREVIEW_TERMINAL_OWNER_CONTEXT_KEY as never) as string | undefined;
}

const rateLimiter = createRateLimiter({
  maxAttempts: 10,
  windowMs: 60_000,
  lockoutMs: 300_000,
});

const previewMcpProjectionRateLimiter = createRateLimiter({
  maxAttempts: 120,
  windowMs: 60_000,
  lockoutMs: 30_000,
});

// Dedicated limiter for HMAC-authenticated webhook paths. Legit providers
// (Pipedream, Twilio, ElevenLabs) retry on failure so the ceiling has to
// tolerate bursts, but we still need a hard cap -- without one, HMAC
// verification work becomes a free DoS surface. 120 req/min per source
// IP covers "provider retrying a stuck delivery" without making the
// endpoint a flood target. Lockout is short (30s) because a banned
// legitimate provider just gets delayed, not permanently silenced.
const webhookRateLimiter = createRateLimiter({
  maxAttempts: 120,
  windowMs: 60_000,
  lockoutMs: 30_000,
});

// Public-site visitor data (2694) arrives from the platform, so every visitor shares
// the platform's source address. Give it its own bounded pre-signature budget instead
// of the webhook quota; the route still enforces its per-site limit after verification.
const siteDataSignatureRateLimiter = createRateLimiter({
  maxAttempts: 6_000,
  windowMs: 60_000,
  lockoutMs: 30_000,
});

// The preview-only acceptance transport uploads two bounded probe assets in
// signed chunks before running two lifecycle commands. It therefore needs a
// short valid burst larger than the generic failed-auth ceiling, and must not
// inherit a lockout caused by unrelated requests sharing a proxy source IP.
// Keep HMAC verification bounded independently at 64 requests per minute.
const acceptanceSignatureRateLimiter = createRateLimiter({
  maxAttempts: 64,
  windowMs: 60_000,
  lockoutMs: 30_000,
});

function getClientIp(c: { req: { header: (name: string) => string | undefined } }): string {
  const forwardedFor = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
  return (
    c.req.header("cf-connecting-ip")?.trim() ||
    c.req.header("x-real-ip")?.trim() ||
    forwardedFor ||
    "127.0.0.1"
  );
}

function getTrustedProxyClientIp(c: { req: { header: (name: string) => string | undefined } }): string {
  // Customer-VPS nginx always overwrites X-Real-IP with its transport peer.
  // CF-Connecting-IP is intentionally excluded because direct callers can
  // supply it and rotate the signature-verification limiter key.
  return c.req.header("x-real-ip")?.trim() || "trusted-proxy-address-unavailable";
}

export function authMiddleware(
  token: string | undefined,
  options?: {
    webhookProviders?: Set<string>;
    resolveMatrixMcpCapability?: (token: string, method: string, path: string) => string | null;
    resolveMatrixMcpRunContext?: (token: string, method: string, path: string) => MatrixMcpRunContext | null;
    /** The local terminal-agent token for calls from inside this machine's terminals. */
    localTerminalAgentToken?: () => string | undefined;
    readApiPublicKey?: () => Promise<string | null | undefined>;
    verifyTerminalTabToken?: TerminalTabCredentials["verifyBinding"];
  },
): MiddlewareHandler {
  const webhookProviders = options?.webhookProviders ?? new Set<string>();

  return async (c, next) => {
    const authHeader = c.req.header("Authorization");
    // Reserve terminal bearers before public and dev bypasses or any other identity verifier.
    if (authHeader?.startsWith(`Bearer ${TERMINAL_TAB_TOKEN_PREFIX}`)) {
      const remoteAddress = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress;
      const ref = token && isTerminalTabTokenRoute(c.req.method, new URL(c.req.raw.url).pathname)
        && isDirectLoopbackCaller(remoteAddress, (name) => c.req.header(name))
        ? await options?.verifyTerminalTabToken?.(authHeader.slice(7))
        : undefined;
      if (!ref) {
        if (!rateLimiter.check(getClientIp(c))) return tooManyRequests(c);
        return unauthorized(c);
      }
      markVerifiedRuntimeBearer(c);
      markVerifiedAgentTerminal(c, ref);
      return nextWithReady(c, next);
    }

    const setTerminalAccess = (actorId: string, accessKey = token) => {
      if (!accessKey || !isPreviewTerminalPath(c.req.path)) return;
      const ownerId = verifyPreviewTerminalAccess({
        value: c.req.header(PREVIEW_TERMINAL_ACCESS_HEADER),
        key: accessKey,
        actorId,
        configuredOwnerIds: [process.env.MATRIX_USER_ID, process.env.MATRIX_CLERK_USER_ID],
        runtimeSlot: process.env.MATRIX_RUNTIME_SLOT,
      });
      if (ownerId) c.set(PREVIEW_TERMINAL_OWNER_CONTEXT_KEY, ownerId);
    };
    // Read JWT config + handle per-call so env-var changes during tests
    // are picked up without recreating the middleware.
    const expectedHandle = process.env.MATRIX_HANDLE;
    const expectedRuntimeSlot = process.env.MATRIX_RUNTIME_SLOT;

    const normalizedPath = c.req.path;
    if ((c.req.method === "GET" && /^\/api\/share\/chats\/[a-f0-9]{64}$/.test(normalizedPath)) || PUBLIC_PATHS.some((p) => normalizedPath === p) ||
        PUBLIC_PREFIXES.some((p) => normalizedPath.startsWith(p))) {
      return nextWithReady(c, next);
    }

    // App iframe paths are authenticated by app-session cookie middleware,
    // not by bearer token. Exempt them here so the session middleware
    // (mounted separately) is the single verifier.
    if (APP_IFRAME_PREFIXES.some((p) => normalizedPath.startsWith(p))) {
      return nextWithReady(c, next);
    }

    // Public site submission and visitor data are authenticated by their narrowly scoped HMAC verifier.
    const siteSignaturePath = c.req.method === "POST"
      ? /^\/api\/internal\/sites\/[a-f0-9-]{36}\/(submit|data)$/.exec(normalizedPath) : null;
    if (siteSignaturePath && c.req.header("x-matrix-site-signature") && c.req.header("x-matrix-site-timestamp")) {
      const limiter = siteSignaturePath[1] === "data" ? siteDataSignatureRateLimiter : webhookRateLimiter;
      if (!limiter.check(getTrustedProxyClientIp(c))) return tooManyRequests(c);
      return nextWithReady(c, next);
    }

    // Public Discover interview links reach the host only through the platform relay; the route verifies its HMAC, freshness and single-use id.
    if (c.req.method === "POST" && normalizedPath === "/api/internal/discovery/respondent" && c.req.header("x-matrix-discovery-signature") && c.req.header("x-matrix-discovery-timestamp")) {
      if (!siteDataSignatureRateLimiter.check(getTrustedProxyClientIp(c))) return tooManyRequests(c);
      return nextWithReady(c, next);
    }

    // Matrix bridge/appservice callbacks and Hermes reply delivery use scoped
    // internal tokens checked by their route handlers. Bypass bearer auth only
    // for those token-bearing paths, while still rate-limiting failed attempts.
    const hasHermesReplyToken = Boolean(c.req.header("X-Matrix-OS-Hermes-Capability"));
    if (normalizedPath.startsWith(MESSAGE_APPSERVICE_PREFIX) || (MESSAGE_HERMES_REPLY_PATH.test(normalizedPath) && hasHermesReplyToken)) {
      const ip = getClientIp(c);
      if (!webhookRateLimiter.check(ip)) {
        return tooManyRequests(c);
      }
      return nextWithReady(c, next);
    }

    // HMAC-authenticated paths (Pipedream integrations webhook): bypass
    // bearer auth but still run through a dedicated webhook rate limiter,
    // so HMAC verification can't become a free DoS target. The route
    // handler validates the signature and returns 401 on mismatch; the
    // rate limiter here protects the verification work itself.
    if (HMAC_WEBHOOK_PREFIXES.some((p) => normalizedPath.startsWith(p))) {
      const ip = getClientIp(c);
      if (!webhookRateLimiter.check(ip)) {
        return tooManyRequests(c);
      }
      return nextWithReady(c, next);
    }

    // Platform-proxied collaboration routes carry a scoped, short-lived actor
    // proof (and, where required, a signed rollout policy). Requiring the
    // owner's MATRIX_AUTH_TOKEN here would reject every collaborator before
    // those route-specific verifiers can run. Their bounded proof decoder and
    // verifier rate-limit each authenticated actor independently; applying a
    // transport-address quota here would let one collaborator block the rest.
    if ((normalizedPath.startsWith(COLLABORATION_HTTP_PREFIX)
      && !COLLABORATION_OWNER_BEARER_PATH.test(normalizedPath))
      || COLLABORATION_WEBSOCKET_PATH.test(normalizedPath)) {
      return nextWithReady(c, next);
    }

    // Exact raw POST is owned by the source-capability consumer. No owner principal is created.
    // Never widen to encoded aliases, query bearers, other methods or an API prefix.
    if (c.req.method === "POST" && normalizedPath === ROUTINE_CLI_EXECUTION_PATH
      && new URL(c.req.raw.url).pathname === ROUTINE_CLI_EXECUTION_PATH) {
      const url = new URL(c.req.raw.url);
      if (url.search || ["x-platform-user-id", "x-platform-verified", "x-matrix-clerk-user-id", "x-matrix-user-id", "x-clerk-user-id"].some(name => c.req.raw.headers.has(name))) return unauthorized(c);
      if (!webhookRateLimiter.check(getTrustedProxyClientIp(c))) return tooManyRequests(c);
      // Keep configured-owner/dev principal fallback unavailable in source-only context.
      return next();
    }

    if (ROUTE_SCOPED_BEARER_PATHS.some((p) => normalizedPath === p)) {
      const ip = getClientIp(c);
      if (!rateLimiter.check(ip)) {
        return tooManyRequests(c);
      }
      return nextWithReady(c, next);
    }

    // A disposable Preview VPS may delegate only MCP projection to its
    // PR-tagged staging broker. The projection handler validates that separate
    // bearer and owner ID; the ordinary runtime token remains required for all
    // other routes.
    if (process.env.MATRIX_PREVIEW_RUNTIME === 'true'
      && process.env.MATRIX_PREVIEW_CUSTOM_MCP_TOKEN
      && (normalizedPath === '/api/internal/mcp-projection'
        || normalizedPath.startsWith('/api/internal/mcp-projection/'))) {
      const ip = getClientIp(c);
      if (!previewMcpProjectionRateLimiter.check(ip)) return tooManyRequests(c);
      return nextWithReady(c, next);
    }

    if (ROUTE_SCOPED_SIGNATURE_PATHS.some((p) => normalizedPath === p)) {
      const ip = getTrustedProxyClientIp(c);
      if (!acceptanceSignatureRateLimiter.check(ip)) {
        return tooManyRequests(c);
      }
      return nextWithReady(c, next);
    }

    // Voice webhook paths use provider-level HMAC verification, not bearer
    // token auth. Only bypass auth for providers that are actually
    // registered and active. Uses the stricter "failed auth" rate limiter
    // because the provider allowlist is narrow and a hit from an unknown
    // provider is already suspicious.
    const webhookMatch = normalizedPath.match(/^\/voice\/webhook\/([a-z0-9-]+)$/);
    const isWebhook = webhookMatch && webhookProviders.has(webhookMatch[1]);
    if (isWebhook) {
      const ip = getClientIp(c);
      if (!rateLimiter.check(ip)) {
        return tooManyRequests(c);
      }
      return nextWithReady(c, next);
    }

    const isWsUpgrade =
      WS_QUERY_TOKEN_PATHS.some((p) => normalizedPath === p) ||
      WS_QUERY_TOKEN_PATH_PATTERNS.some((pattern) => pattern.test(normalizedPath));

    // Only accept query param token for WebSocket upgrades (browsers can't set
    // Authorization headers on WS connections). REST endpoints must use headers.
    let queryToken: string | null = null;
    if (isWsUpgrade) {
      try {
        queryToken = new URL(c.req.url).searchParams.get("token");
      } catch (err: unknown) {
        if (!(err instanceof TypeError)) {
          console.error("[auth] Unexpected error parsing WS URL:", err);
        }
      }
    }

    const appOsUpgrade = normalizedPath === "/ws/app-os" && c.req.method === "GET"
      && c.req.header("upgrade")?.toLowerCase() === "websocket";
    // An explicit App OS query credential takes precedence over an ingress bearer.
    const presentedToken = appOsUpgrade && queryToken ? queryToken
      : authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : queryToken;

    // Spec 2773 K3: the public API and App OS socket enforce token scope and computer.
    if ((normalizedPath.startsWith("/api/v1/") || appOsUpgrade) && presentedToken
      && looksLikeJwt(presentedToken) && isApiAccessTokenCandidate(presentedToken)) {
      const apiKey = readApiJwtKeyConfig(process.env, await options?.readApiPublicKey?.());
      const claims = apiKey && await verifyApiAccessJwt(presentedToken, apiKey);
      if (!claims) return unauthorized(c);
      c.set(API_TOKEN_CLAIMS_CONTEXT_KEY as never, claims as never);
      return nextWithReady(c, next);
    }

    if (!token) {
      if (process.env.MATRIX_AUTH_ALLOW_INSECURE_DEV === "1") {
        return nextWithReady(c, next);
      }
      console.error("[auth] MATRIX_AUTH_TOKEN is not configured; rejecting protected request");
      return unauthorized(c);
    }

    // Calls from inside this machine's terminals (spec 2692): owner-level, but only on
    // the terminal-agent routes and only from a direct loopback caller.
    const localTerminalToken = options?.localTerminalAgentToken?.();
    if (presentedToken && localTerminalToken && timingSafeCompare(presentedToken, localTerminalToken)) {
      const remoteAddress = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress;
      if (!isLocalTerminalAgentRoute(c.req.method, new URL(c.req.raw.url).pathname)
        || !isDirectLoopbackCaller(remoteAddress, (name) => c.req.header(name))) {
        if (!rateLimiter.check(getClientIp(c))) return tooManyRequests(c);
        return unauthorized(c);
      }
      markVerifiedRuntimeBearer(c);
      markVerifiedLocalTerminal(c);
      return nextWithReady(c, next);
    }

    if (presentedToken) {
      const matrixMcpContext = options?.resolveMatrixMcpRunContext?.(presentedToken, c.req.method, normalizedPath);
      const matrixMcpActor = matrixMcpContext?.actorId
        ?? (!options?.resolveMatrixMcpRunContext
          ? options?.resolveMatrixMcpCapability?.(presentedToken, c.req.method, normalizedPath)
          : null);
      if (matrixMcpActor) {
        if (c.req.header("x-platform-user-id") || c.req.header("x-platform-verified")) return unauthorized(c);
        setPlatformVerifiedPrincipal(c, matrixMcpActor);
        markDelegatedRunPrincipal(c);
        c.set(MATRIX_MCP_RUN_CONTEXT_KEY as never, matrixMcpContext ?? { actorId: matrixMcpActor });
        return nextWithReady(c, next);
      }
      // Scope checks use the raw URL path. Hono may decode percent-encoded
      // aliases before routing, which must not grant a recipe bearer access.
      const hermesActor = resolveHermesIntegrationCapability(presentedToken, c.req.method,
        new URL(c.req.raw.url).pathname);
      if (hermesActor) {
        // This run-scoped bearer carries its own actor; caller-supplied
        // platform identity headers are never accepted with it.
        if (c.req.header("x-platform-user-id") || c.req.header("x-platform-verified")) return unauthorized(c);
        setPlatformVerifiedPrincipal(c, hermesActor);
        markDelegatedRunPrincipal(c);
        return nextWithReady(c, next);
      }
    }

    // JWT path: if the bearer looks like a JWT and we have a JWT key, treat
    // JWT validation as terminal. Falling back to the legacy shared-secret
    // path would let an attacker reuse a JWT-shaped token string as the
    // legacy bearer and bypass the JWT verifier entirely.
    const jwtKey = presentedToken && looksLikeJwt(presentedToken) ? await readJwtKeyConfig() : null;
    if (presentedToken && jwtKey) {
      try {
        const claims = await validateSyncJwt(presentedToken, {
          ...jwtKey,
          expectedHandle,
          expectedRuntimeSlot,
        });
        // Stash claims on the Hono context so downstream handlers can
        // resolve the authenticated Clerk userId through the request principal.
        c.set(JWT_CLAIMS_CONTEXT_KEY, claims);
        markVerifiedRuntimeBearer(c);
        setTerminalAccess(claims.sub);
        return nextWithReady(c, next);
      } catch (err) {
        // Fall through. We don't expose JWT failure reasons to the client,
        // but a debug log here prevents a misconfigured PLATFORM_JWT_SECRET
        // from silently locking out every platform-issued token with zero
        // operator signal.
        console.warn(
          "[auth] JWT validation failed:",
          (err as Error).message,
        );
        const ip = getClientIp(c);
        if (!rateLimiter.check(ip)) {
          return tooManyRequests(c);
        }
        return unauthorized(c);
      }
    }

    // A proven disposable home may trust its isolated preview platform for
    // owner APIs without replacing production's runtime/control credential.
    const previewToken = process.env.MATRIX_PREVIEW_PLATFORM_AUTH_TOKEN;
    if (process.env.MATRIX_PREVIEW_RUNTIME === "true"
      && /^pr-[1-9][0-9]{0,8}$/.test(expectedHandle ?? "") && expectedRuntimeSlot === expectedHandle
      && previewToken && /^[a-f0-9]{64}$/.test(previewToken)
      && presentedToken && timingSafeCompare(presentedToken, previewToken)
      && isPreviewOwnerApiPath(normalizedPath, isWsUpgrade)) {
      const actor = readPlatformVerifiedUserId(c, previewToken);
      const owners = [...new Set([process.env.MATRIX_USER_ID, process.env.MATRIX_CLERK_USER_ID].filter(Boolean))];
      if (!actor || owners.length !== 1 || actor !== owners[0]) {
        if (!rateLimiter.check(getClientIp(c))) return tooManyRequests(c);
        return unauthorized(c);
      }
      markVerifiedRuntimeBearer(c);
      setPlatformVerifiedPrincipal(c, actor);
      setTerminalAccess(actor, previewToken);
      return nextWithReady(c, next);
    }

    const legacyHeaderOk =
      token && authHeader && timingSafeCompare(authHeader, `Bearer ${token}`);
    const legacyQueryOk =
      token && isWsUpgrade && queryToken && timingSafeCompare(queryToken, token);

    if (legacyHeaderOk) {
      markVerifiedRuntimeBearer(c);
      const platformUserId = readPlatformVerifiedUserId(c, token);
      if (platformUserId) {
        setPlatformVerifiedPrincipal(c, platformUserId);
        if (verifyPlatformHumanDeviceProof(c, token, platformUserId)) markVerifiedHumanDevice(c);
        setTerminalAccess(platformUserId);
      }
      return nextWithReady(c, next);
    }

    if (legacyQueryOk) {
      return nextWithReady(c, next);
    }

    // Only rate-limit failed auth attempts
    const ip = getClientIp(c);
    if (!rateLimiter.check(ip)) {
      return tooManyRequests(c);
    }

    return unauthorized(c);
  };
}
