import { attachMissionWorkerAdmission } from "./public-api/mission-worker-admission.js";
import { attachPlacementTicket } from './public-api/placement-ticket.js';
import {
  apiAccessBearer, verifyLiveApiAccessJwt, type ApiAccessKeys,
} from './api-tokens/access-keys.js';
import { recordProxyComputerDenial } from './public-api/external-action-log.js';
import { CHAT_EXPECTED_TARGET_HEADER, isSharedAppOpenPath } from "@matrix-os/contracts";
import { isRabbitTemplateBrowserBindingPath } from '@matrix-os/contracts/public-api';
import { isRabbitTemplateSessionPath } from '@matrix-os/contracts/rabbits';
import { isGmailOAuthCallback, isGmailPipedreamCallback } from './integration-public-path.js';
import { loadPilotCohortPolicy, isPilotCohortMember } from '@matrix-os/contracts';
import { isPilotAppCapabilityRequest } from './pilot-cohort-access.js';
import { readAuthShellRequestBody, resolveAuthShellBrowserHost } from "./auth-shell-request.js";
import { whatsappPrimaryHandoffResponse } from "./whatsapp/primary-handoff.js";
import {
  buildPreviewTerminalAccess,
  PREVIEW_TERMINAL_ACCESS_HEADER,
} from "./preview-terminal-access.js";
import { randomBytes } from 'node:crypto';
import { authenticatedApprovalProxyProofs } from './owner-approval-proofs.js';
import { attachRabbitTemplateSessionProof, matchesRabbitTemplateBrowserTarget } from './rabbit-template-sessions.js';
import { setGmailHostedConsentProof } from './gmail-hosted-revocation-proof.js';
import type { BrowserApprovalMachineLookup } from './browser-approval-machine-lookup.js';
import type { BrowserApprovalPolicy } from './browser-dev-approval-policy.js';
export { authenticatedApprovalProxyProof } from './canonical-owner-approval-proxy.js';
import { browserApprovalProofHeader } from './browser-chat-approval-proof.js';
import { authenticatedPreviewDriveProxyProof } from './preview-drive-proxy-proof.js';
import { PREVIEW_DRIVE_TURN_PROOF_HEADER } from './preview-drive-turn-proof.js';
import { parseChatShareRoute, proxyChatShare } from './chat-share-proxy.js';
import { isMobileActionRelayRequest } from './mobile-action-relay.js';
import { fetchRuntimeProxy, shouldReleaseRuntimeProxyTimeout } from "./runtime-proxy-fetch.js";
export { fetchRuntimeProxy } from "./runtime-proxy-fetch.js";
import type { Context, MiddlewareHandler } from 'hono';
import type Dockerode from 'dockerode';
import type { Agent } from 'undici';
import { fonts, lightFg, palette, radii } from '@matrix-os/brand/tokens';
import type { Orchestrator } from './orchestrator.js';
import type { ClerkAuth } from './clerk-auth.js';
import {
  type PlatformDB,
  type UserMachineRecord,
  getAccessibleActiveUserMachineByClerkId,
  getActiveUserMachineByHandle,
  getContainer,
  getAccessibleRunningUserMachineByClerkId,
  getRunningUserMachineByHandle,
  updateLastActive,
} from './db.js';
import { canClerkUserAccessMachine, canRouteMachineOnPreviewHost, previewHandleFromHost } from './customer-vps-preview.js';
import { issueSyncJwt } from './sync-jwt.js';
import type { EntitlementAccessDecision } from './profile-routing.js';
import type { SubstrateRegistry } from './substrates/registry.js';
import { noteOwnerReachedRuntime, prefersJsonWakeResponse, prepareOnDemandUpstream, takesOnDemandPath, wakeRefusalResponse } from './substrates/substrate-wake.js';
import { sendWithAsleepRetry } from './substrates/runtime-asleep.js';
import { applyUpstreamCredentials, dispatcherForUpstream, stripUpstreamCredentials } from './substrates/upstream-transport.js';
import { buildRuntimeUserProof } from './runtime-auth.js';
import { buildRuntimeAuthToken } from './platform-token.js';
import { isOwnedTunnelDown, ownedOfflineResponse } from './owned-machines/offline-page.js';
import {
  buildPlatformVerificationToken,
  timingSafeTokenEquals,
} from './platform-token.js';
import {
  applyNoStoreResponseHeaders,
  sanitizeProxyResponseHeaders,
} from './proxy-headers.js';
import {
  buildBillingSetupPath,
  buildForwardedQueryString,
  buildPostAuthRedirectPath,
  routineChatAuthReturnPath,
  getPlatformShellAssetUpstreamPath,
  getAuthShellOrigin,
  isAppDomainGatewayPath,
  isBillingSetupPath,
  isSignupBillingHandoff,
  isPlatformShellAssetNamespacePath,
  isPlatformShellServerAction,
  readRuntimeSlotSelection,
  shouldProxyAuthShellForUnroutedUser,
  shouldProxyShellForBillingGate,
} from './request-routing.js';
import { getSignupBillingHandoffPage } from './signup-billing-handoff-page.js';
import { isAppDomainHost, isCodeDomainHost } from './ws-upgrade.js';
import { appOrigin } from './origins.js';
import { gmailBrowserHandoff } from './gmail-browser-handoff.js';
import {
  CLERK_SCRIPT_ORIGIN,
  getAuthPage,
  getNoContainerPage,
  getVpsBootPage,
} from './auth-pages.js';
import { appDomainServiceWorkerResponse, serviceWorkerMaintenanceResponse } from './app-domain-service-worker.js';
import { isPostHogRelayPath, proxyPostHogRelay } from './posthog-relay.js';
import {
  CODE_SESSION_EXPIRES_IN_SEC,
  NATIVE_APP_SESSION_PROXY_HEADER,
  buildCodeSessionCookie,
} from './session-cookies.js';
import { HANDLE_PATTERN, describeError } from './platform-route-utils.js';
import {
  APP_ASSET_ROUTE_OMITTED_QUERY_PARAMS,
  EDGE_SECRET_HEADER,
  applyAppDomainRuntimeAssetCacheHeaders,
  applyCookieRoutedShellAssetCacheHeaders,
  applySandboxedAppAssetCorsHeaders,
  buildAppDomainProxyResponse,
  buildCodeDomainProxyHeaders,
  buildForwardedProxyHeaders,
  hasValidExplicitVmAppAssetToken,
  isAppDomainStaticAssetPath,
  isCodeDomainStaticAssetPath,
  isViteAppAssetPath,
  readAppAssetRouteToken,
  setVerifiedHumanDeviceProxyHeader,
  shouldForwardProxyHeader,
} from './session-routing-proxy.js';
import {
  type AppDomainIdentity,
  buildAppRouteCookie,
  buildShellRouteCookie,
  buildShellRuntimeSlotCookie,
  hasExplicitVmNativeAppStreamCapability,
  isInternalRuntimeApiPath,
  isNativeAppStreamPath,
  readAppDomainRouteCookie,
  readExplicitVmRoute,
  readMobileAppRouteCookie,
  readMobileAppSessionRoutingHandle,
  readShellRouteCookie,
  readShellRuntimeSlotCookie,
  resolveAppDomainIdentity,
  renewedUserSessionLifetime,
  shouldMarkNativeAppSession,
} from './session-routing-identity.js';
import {
  buildPlatformUserProof,
  getTrustedSessionRouteHost,
} from './session-routing-websocket.js';
import {
  resolveContainerEndpoint,
} from './container-endpoint.js';
import { scopeExplicitVmAppSessionCookie } from './session-routing-cookie-rewrite.js';
import { isolateAppDocumentBesideLogin, withholdValidatorsBesideLogin } from './app-document-login-guard.js';
import { logAppDomainUpstreamFailure } from './app-domain-upstream-log.js';
import { isFailedRuntimeBuild } from './substrates/metal-registration-window.js';

export function isPlatformRuntimeShellPath(path: string): boolean {
  return path === '/runtime' || path === '/onboarding/computer';
}

export function shouldServePlatformRuntimeShell(input: {
  isAppDomain: boolean;
  path: string;
  userId: string;
  identitySource?: AppDomainIdentity['source'];
}): boolean {
  return Boolean(
    input.isAppDomain &&
    input.userId &&
    isPlatformRuntimeShellPath(input.path) &&
    input.identitySource !== 'mobile-session' &&
    input.identitySource !== 'static-route'
  );
}


interface CreateSessionRoutingMiddlewareOpts {
  db: PlatformDB;
  docker?: Dockerode;
  orchestrator: Orchestrator;
  clerkAuth?: ClerkAuth;
  appEnv: NodeJS.ProcessEnv;
  browserApprovals: { policy: BrowserApprovalPolicy; lookup?: BrowserApprovalMachineLookup };
  platformSecret: string;
  platformJwtSecret: string;
  apiAccessKeys: ApiAccessKeys | null;
  legacyContainerRoutingEnabled: boolean;
  /** A free provisioner exists (spec 2691): the pre-VPS page offers free setup to owners the journey offers it to. */
  freePlanAvailable?: boolean;
  /** Free signup needs no invite, so the public sign-up hero may describe the Free plan. */
  freeSignupOffer?: boolean;
  resolveFreeSleepMinutes?: () => Promise<number>;
  proxyTimeoutMs: number;
  authShellProxyTimeoutMs: number;
  codeServerPort: number;
  wsTokenExpiresInSec: number;
  containerProxyDispatcher: Agent;
  customerVpsProxyDispatcher: Agent;
  applyNoStoreHeaders: (c: Context) => void;
  getRuntimeEntitlementDecision: (env: NodeJS.ProcessEnv) => EntitlementAccessDecision;
  getRuntimeEntitlementDecisionForUser: (
    db: PlatformDB,
    clerkUserId: string,
    env: NodeJS.ProcessEnv,
    runtimeSlot?: string,
    provisioningClass?: string,
  ) => Promise<EntitlementAccessDecision>;
  getGatewayUrlForHandle: (handle: string) => string;
  logRouteError: (context: string, err: unknown) => void;
  substrates: SubstrateRegistry;
}

function runtimeSubstrateUnavailableResponse(c: Context, applyNoStoreHeaders: (c: Context) => void): Response {
  applyNoStoreHeaders(c);
  return c.text('Matrix OS computer unavailable', 503);
}


function logCodeDomainUpstreamFailure(opts: {
  handle: string;
  runtimeSlot?: string | null;
  publicIPv4?: string | null;
  path: string;
  status: number;
}): void {
  console.warn(
    `[platform] code-domain vps upstream 5xx handle=${opts.handle} runtimeSlot=${opts.runtimeSlot ?? 'unknown'} publicIPv4=${opts.publicIPv4 ?? 'unknown'} path=${JSON.stringify(opts.path)} status=${opts.status}`,
  );
}

function applyAuthPageHeaders(
  c: Context,
  scriptNonce: string,
  applyNoStoreHeaders: (c: Context) => void,
): void {
  applyNoStoreHeaders(c);
  c.header('X-Frame-Options', 'DENY');
  c.header(
    'Content-Security-Policy',
    `frame-ancestors 'none'; script-src 'self' 'nonce-${scriptNonce}' ${CLERK_SCRIPT_ORIGIN} https://challenges.cloudflare.com https://www.googletagmanager.com; worker-src 'self' blob:; frame-src https://challenges.cloudflare.com; object-src 'none'; base-uri 'none'`,
  );
}

function platformRuntimeShellUnavailableResponse(
  c: Context,
  applyNoStoreHeaders: (c: Context) => void,
): Response {
  const retryPath = isPlatformRuntimeShellPath(c.req.path) ? c.req.path : '/runtime';
  applyNoStoreHeaders(c);
  c.header('Retry-After', '5');
  c.header('X-Frame-Options', 'DENY');
  c.header(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
  );
  return c.html(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Matrix OS temporarily unavailable</title>
  <style>
    :root { --font-instrument: 'Instrument Sans'; color-scheme: dark; font-family: ${fonts.sans}; }
    body { display: grid; min-height: 100vh; margin: 0; place-items: center; background: ${palette.deep}; color: ${lightFg}; }
    main { width: min(32rem, calc(100% - 3rem)); text-align: center; }
    h1 { margin: 0 0 0.75rem; font-size: clamp(1.5rem, 5vw, 2.25rem); }
    p { margin: 0 0 1.5rem; color: ${palette.cream}; line-height: 1.6; }
    a { display: inline-block; border: 1px solid ${palette.subtle}; border-radius: ${radii.pill}; padding: 0.7rem 1.1rem; color: inherit; text-decoration: none; }
    a:focus-visible { outline: 3px solid ${palette.ember}; outline-offset: 3px; }
  </style>
</head>
<body>
  <main>
    <h1>Matrix OS shell unavailable</h1>
    <p>The computer setup shell could not be loaded. Please try again in a moment.</p>
    <a href="${retryPath}">Try again</a>
  </main>
</body>
</html>`, 503);
}

export function createSessionRoutingMiddleware(opts: CreateSessionRoutingMiddlewareOpts): MiddlewareHandler {
  const pilotCohortPolicy = loadPilotCohortPolicy(opts.appEnv);
  const {
    db,
    docker,
    orchestrator,
    clerkAuth,
    appEnv,
    browserApprovals,
    platformSecret,
    platformJwtSecret,
    apiAccessKeys,
    legacyContainerRoutingEnabled,
    freePlanAvailable = false,
    freeSignupOffer = false,
    proxyTimeoutMs,
    authShellProxyTimeoutMs,
    codeServerPort,
    wsTokenExpiresInSec,
    containerProxyDispatcher,
    customerVpsProxyDispatcher,
    applyNoStoreHeaders,
    getRuntimeEntitlementDecision,
    getRuntimeEntitlementDecisionForUser,
    getGatewayUrlForHandle,
    logRouteError,
    substrates,
  } = opts;
  async function freePlanPageOptions() {
    return { freePlanAvailable, freeSignupOffer, freeSleepMinutes: await opts.resolveFreeSleepMinutes?.() };
  }

  const browserProofOptions = {
    browserApprovalsEnabled: browserApprovals.policy.kind === 'global',
    browserApprovalDevScope: browserApprovals.policy.kind === 'scoped' ? browserApprovals.policy.scope : undefined,
    browserApprovalMachineLookup: browserApprovals.lookup,
  };

  async function proxyAuthShell(
    c: Context,
    host: string,
    proxyOpts: {
      assetRequest?: boolean;
      /** Data-free public page: on upstream failure answer a bounded 503, never an auth page. */
      publicPage?: boolean;
      preserveUpstreamCacheHeaders?: boolean;
      redirectToBillingOnFailure?: boolean;
      upstreamPath?: string;
    } = {},
  ): Promise<Response> {
    const upstream = new URL(c.req.url);
    const targetUrl = `${getAuthShellOrigin(appEnv)}${proxyOpts.upstreamPath ?? upstream.pathname}${upstream.search}`;
    const headers = new Headers();
    for (const [key, value] of Object.entries(c.req.header())) {
      const lowerKey = key.toLowerCase();
      if (lowerKey !== 'host' && value) {
        headers.set(key, value);
      }
    }
    headers.set('host', new URL(getAuthShellOrigin(appEnv)).host);
    // The public browser host is operator configuration; the incoming host
    // can be the trusted Cloud Run service behind the browser proxy.
    headers.set('x-forwarded-host', resolveAuthShellBrowserHost(appEnv, host));
    // The auth shell is a local plain-HTTP Next server. Forwarding "https" here
    // makes Next 16 attempt internal self-proxy requests to https://localhost:3200.
    headers.set('x-forwarded-proto', 'http');
    headers.set('accept-encoding', 'identity');
    headers.set('connection', 'close');
    const body = await readAuthShellRequestBody(c.req);

    try {
      const response = await fetch(targetUrl, {
        method: c.req.method,
        headers,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(authShellProxyTimeoutMs),
      });
      if (response.status >= 500) logAppDomainUpstreamFailure('auth-shell', c, response.status);
      const responseHeaders = sanitizeProxyResponseHeaders(response.headers);
      if (!proxyOpts.preserveUpstreamCacheHeaders) {
        applyNoStoreResponseHeaders(responseHeaders);
      }
      return new Response(response.body, {
        status: response.status,
        headers: responseHeaders,
      });
    } catch (err: unknown) {
      logRouteError('app-domain auth-shell proxy', err);
      if (isPlatformRuntimeShellPath(c.req.path)) {
        return platformRuntimeShellUnavailableResponse(c, applyNoStoreHeaders);
      }
      if (proxyOpts.assetRequest) {
        applyNoStoreHeaders(c);
        c.header('Retry-After', '5');
        return c.text('Matrix OS shell asset unavailable', 503);
      }
      if (proxyOpts.publicPage) {
        applyNoStoreHeaders(c);
        c.header('Retry-After', '5');
        return c.text('Matrix OS shell unavailable', 503);
      }
      if (isSignupBillingHandoff(c.req.url)) {
        const publishableKey = appEnv.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
        if (!publishableKey) {
          applyNoStoreHeaders(c);
          return c.text('Matrix OS shell unavailable', 503);
        }
        const scriptNonce = randomBytes(16).toString('base64');
        applyAuthPageHeaders(c, scriptNonce, applyNoStoreHeaders);
        const requestUrl = new URL(c.req.url);
        return c.html(getSignupBillingHandoffPage({
          publishableKey,
          scriptNonce,
          redirectTarget: `${requestUrl.pathname}${requestUrl.search}`,
        }));
      }
      if (proxyOpts.redirectToBillingOnFailure !== false && !isBillingSetupPath(c.req.url)) {
        return c.redirect(buildBillingSetupPath(c.req.url), 302);
      }
      const publishableKey = appEnv.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
      if (!publishableKey) {
        return c.text('Matrix OS shell unavailable', 503);
      }
      applyNoStoreHeaders(c);
      const scriptNonce = randomBytes(16).toString('base64');
      applyAuthPageHeaders(c, scriptNonce, applyNoStoreHeaders);
      const authMode = c.req.path.startsWith('/sign-up') ? 'sign-up' : 'sign-in';
      return c.html(
        getAuthPage(publishableKey, authMode, scriptNonce, buildPostAuthRedirectPath(c.req.url), appOrigin(appEnv), await freePlanPageOptions()),
        200,
      );
    }
  }

  async function maybeServeBillingRecoveryShell(
    c: Context,
    host: string,
    identity: AppDomainIdentity,
    upstreamPath: string,
    runtimeSlot?: string,
  ): Promise<Response | null> {
    // The VPS shell trusts platform sessions and therefore skips its own billing gate.
    // Serve recovery documents from the platform shell so an inactive customer never
    // lands in a shell whose runtime requests are correctly rejected with 402.
    if (
      !isAppDomainHost(host)
      || !identity.userId
      || identity.source === 'mobile-session'
      || identity.source === 'static-route'
      || isAppDomainStaticAssetPath(upstreamPath)
      || !shouldProxyShellForBillingGate({
        isAppDomain: true,
        method: c.req.method,
        upstreamPath,
      })
    ) {
      return null;
    }
    if (!isBillingSetupPath(c.req.url)) {
      applyNoStoreHeaders(c);
      return c.redirect(buildBillingSetupPath(c.req.url, runtimeSlot), 302);
    }
    return proxyAuthShell(c, host, { redirectToBillingOnFailure: false });
  }

  async function issueWebSocketTokenResponse(
    c: Context,
    identity: AppDomainIdentity,
    target: { clerkUserId: string; handle: string; runtimeSlot?: string },
  ): Promise<Response> {
    applyNoStoreHeaders(c);
    if (!platformJwtSecret) {
      return c.json({ error: 'WebSocket auth unavailable' }, 503);
    }
    const now = Math.floor(Date.now() / 1000);
    const expiresInSec = renewedUserSessionLifetime(identity, wsTokenExpiresInSec, now);
    if (expiresInSec <= 0) return c.json({ error: 'Unauthorized' }, 401);
    const issued = await issueSyncJwt({
      secret: platformJwtSecret,
      clerkUserId: target.clerkUserId,
      handle: target.handle,
      gatewayUrl: getGatewayUrlForHandle(target.handle),
      runtimeSlot: target.runtimeSlot,
      expiresInSec,
      now,
    });
    return c.json({
      token: issued.token,
      expiresAt: issued.expiresAt,
    });
  }

  async function renewCodeSession(
    headers: Headers,
    identity: AppDomainIdentity & { userId: string },
    target: { handle: string; runtimeSlot?: string },
  ): Promise<void> {
    if (!platformJwtSecret) return;
    const now = Math.floor(Date.now() / 1000);
    const expiresInSec = renewedUserSessionLifetime(identity, CODE_SESSION_EXPIRES_IN_SEC, now);
    // Within the clock tolerance an ended sign-in still verifies, but it must not get a new token.
    if (expiresInSec <= 0) return;
    const issued = await issueSyncJwt({
      secret: platformJwtSecret,
      clerkUserId: identity.userId,
      handle: target.handle,
      gatewayUrl: 'https://code.matrix-os.com',
      sessionProvenance: identity.sessionProvenance,
      verifiedHumanBrowser: identity.source === 'auth' && identity.sessionProvenance === 'clerk-browser' && identity.verifiedHumanBrowserExpiresAt !== undefined
        && identity.verifiedHumanBrowserExpiresAt > now ? true : undefined,
      runtimeSlot: target.runtimeSlot,
      expiresInSec,
      now,
    });
    headers.append('set-cookie', buildCodeSessionCookie(issued.token));
  }

  return async (c, next) => {
    const host = getTrustedSessionRouteHost(
      c.req.header('host'),
      c.req.header('x-forwarded-host'),
      c.req.header(EDGE_SECRET_HEADER),
      appEnv.EDGE_ROUTER_SECRET,
    );
    const gmailHandoff = gmailBrowserHandoff(c, host, appEnv);
    if (gmailHandoff) return gmailHandoff;
    const isAppDomain = isAppDomainHost(host);
    const isCodeDomain = isCodeDomainHost(host);
    if (!isAppDomain && !isCodeDomain) return next();
    const previewHostHandle = previewHandleFromHost(host);
    const reqPath = c.req.path;
    if (isInternalRuntimeApiPath(reqPath)) {
      applyNoStoreHeaders(c);
      return c.text('Not Found', 404);
    }

    // Device-flow paths are served directly by the platform's auth-routes.ts
    // (registered above). In normal dispatch they never reach this middleware,
    // but we short-circuit explicitly so a misconfigured PLATFORM_JWT_SECRET or
    // a future refactor can't accidentally proxy them into a user container.
    if (isAppDomain && parseChatShareRoute(reqPath)) {
      return proxyChatShare(c, db, customerVpsProxyDispatcher, appEnv.EDGE_ROUTER_SECRET, host,
        platformSecret ? { substrates, platformSecret } : undefined);
    }
    if (isAppDomain && reqPath === '/service-worker.js') {
      return appDomainServiceWorkerResponse();
    }
    // Before identity routing, so it also reaches signed-out browsers.
    const maintenance = isAppDomain ? serviceWorkerMaintenanceResponse(c.req.raw, reqPath) : null;
    if (maintenance) return maintenance;
    if (isAppDomain && isPlatformShellAssetNamespacePath(reqPath)) {
      if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
        applyNoStoreHeaders(c);
        c.header('Allow', 'GET, HEAD');
        return c.text('Method Not Allowed', 405);
      }
      const upstreamPath = getPlatformShellAssetUpstreamPath(reqPath);
      if (!upstreamPath) {
        applyNoStoreHeaders(c);
        return c.text('Not Found', 404);
      }
      return proxyAuthShell(c, host, {
        assetRequest: true,
        preserveUpstreamCacheHeaders: upstreamPath.startsWith('/_next/static/'),
        redirectToBillingOnFailure: false,
        upstreamPath,
      });
    }
    // Org-link hand-off (spec 2693): a public, data-free page that only offers
    // to open the desktop app. Serve it from the platform shell before identity,
    // computer-boot or billing routing so neither can block the hand-off.
    if (isAppDomain && isSharedAppOpenPath(reqPath)) {
      if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
        applyNoStoreHeaders(c);
        c.header('Allow', 'GET, HEAD');
        return c.text('Method Not Allowed', 405);
      }
      return proxyAuthShell(c, host, { publicPage: true, redirectToBillingOnFailure: false });
    }
    if (isAppDomain && isPostHogRelayPath(reqPath)) {
      return proxyPostHogRelay(c, { logRouteError: logRouteError });
    }
    if (isAppDomain && (
      reqPath === '/auth/device' ||
      reqPath.startsWith('/auth/device/') ||
      reqPath.startsWith('/api/auth/device/') ||
      reqPath === '/api/auth/app-session' ||
      reqPath === '/api/auth/computers' ||
      (reqPath === '/api/auth/runtime-selection' && c.req.method === 'POST') ||
      reqPath === '/api/auth/provision-runtime' ||
      reqPath === '/api/journey' ||
      reqPath === '/api/journey/retry-provision'
    )) {
      return next();
    }
    if ((isAppDomain || isCodeDomain) && (reqPath === '/vps' || reqPath.startsWith('/vps/'))) {
      return next();
    }
    if ((isAppDomain || isCodeDomain) && reqPath.startsWith('/internal/containers/')) {
      return next();
    }
    const isPublicIntegrationPath =
      isGmailOAuthCallback(c.req.method, reqPath) || isGmailPipedreamCallback(c.req.method, reqPath) ||
      reqPath === '/api/integrations/available' ||
      reqPath.startsWith('/api/integrations/webhook/');
    const isIntegrationPath =
      reqPath === '/auth/gmail' ||
      reqPath === '/api/integrations' || reqPath.startsWith('/api/integrations/');
    const isCustomMcpPath =
      reqPath === '/api/mcp-servers' || reqPath.startsWith('/api/mcp-servers/');
    const isPublicCustomMcpCallback =
      c.req.method === 'GET' && (reqPath === '/api/mcp-servers/oauth/callback'
        || reqPath === '/api/mcp-servers/oauth/client-metadata');
    if (isAppDomain && (isPublicIntegrationPath || isPublicCustomMcpCallback)) {
      return next();
    }
    if (isAppDomain && reqPath === '/voice/webhook/twilio') {
      const webhookUrl = new URL(c.req.url);
      const handle = webhookUrl.searchParams.get('handle') ?? '';
      if (!HANDLE_PATTERN.test(handle)) {
        return c.json({ error: 'Invalid handle' }, 400);
      }

      const runningMachine = await getRunningUserMachineByHandle(db, handle);
      if (!runningMachine || !canRouteMachineOnPreviewHost(host, runningMachine)) {
        return c.json({ error: 'VPS unavailable' }, 404);
      }

      const qs = buildForwardedQueryString(c.req.url, APP_ASSET_ROUTE_OMITTED_QUERY_PARAMS);
      const resolution = substrates.resolveUpstream(runningMachine, { path: reqPath, queryString: qs });
      if (resolution.kind !== 'upstream') {
        return c.json({ error: 'VPS unreachable' }, 502);
      }
      const { upstream: webhookUpstream } = resolution;
      const targetUrl = webhookUpstream.url;
      const ownedUpstream = runningMachine.substrate === 'owned';

      const headers = new Headers();
      for (const [key, value] of Object.entries(c.req.header())) {
        if (shouldForwardProxyHeader(key, value)) {
          headers.set(key, value);
        }
      }
      headers.set('host', ownedUpstream ? webhookUpstream.hostHeader : 'app.matrix-os.com');
      headers.set('x-forwarded-host', host);
      headers.set('x-forwarded-proto', 'https');
      headers.set('accept-encoding', 'identity');
      headers.set('connection', 'close');
      if (platformSecret) {
        headers.set('authorization', `Bearer ${buildRuntimeAuthToken(runningMachine, platformSecret)}`);
      }
      applyUpstreamCredentials(headers, webhookUpstream);

      try {
        const upstream = await fetch(targetUrl, {
          method: c.req.method,
          headers,
          redirect: 'manual',
          signal: AbortSignal.timeout(proxyTimeoutMs),
          body: ['GET', 'HEAD'].includes(c.req.method) ? undefined : await c.req.blob(),
          dispatcher: dispatcherForUpstream(webhookUpstream, customerVpsProxyDispatcher),
        } as RequestInit & { dispatcher: Agent });
        const responseHeaders = sanitizeProxyResponseHeaders(upstream.headers);
        stripUpstreamCredentials(responseHeaders, webhookUpstream);
        return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
      } catch (err: unknown) {
        logRouteError('app-domain voice webhook proxy', err);
        return c.json({ error: 'VPS unreachable' }, 502);
      }
    }

    const authHeader = c.req.header('authorization');
    const cookieHeader = c.req.header('cookie');
    const path = c.req.path;
    if (isAppDomain && !isAppDomainStaticAssetPath(path) && isPlatformShellServerAction({
      method: c.req.method,
      path,
      actionId: c.req.header('next-action'),
      deploymentId: c.req.header('x-deployment-id'),
    })) {
      return proxyAuthShell(c, host, { redirectToBillingOnFailure: false });
    }
    const explicitVmRoute = isAppDomain ? readExplicitVmRoute(path) : null;
    const explicitVmRouteHasValidAppAssetToken = Boolean(
      explicitVmRoute &&
      hasValidExplicitVmAppAssetToken({
        method: c.req.method,
        rawUrl: c.req.url,
        route: explicitVmRoute,
        platformSecret,
      }),
    );
    const explicitVmRouteHasNativeAppStreamCapability = Boolean(
      explicitVmRoute && hasExplicitVmNativeAppStreamCapability(c.req.method, explicitVmRoute),
    );
    // Spec 2794 §6: a push action reaches the gateway without Clerk; the gateway checks the action token and device proof.
    // The same test gates the relay's source limit and 1 KiB cap, mounted ahead of this middleware.
    const explicitVmRouteHasMobileActionCapability = Boolean(explicitVmRoute) && isMobileActionRelayRequest(c.req.method, path);
    const explicitVmRouteHasCredentiallessCapability =
      explicitVmRouteHasValidAppAssetToken || explicitVmRouteHasNativeAppStreamCapability
      || explicitVmRouteHasMobileActionCapability;
    if (
      explicitVmRoute
      && isNativeAppStreamPath(explicitVmRoute.upstreamPath)
      && !explicitVmRouteHasNativeAppStreamCapability
    ) {
      applyNoStoreHeaders(c);
      return c.text('Unauthorized', 401);
    }
    const runtimeSelection = readRuntimeSlotSelection(c.req.url);
    const cookieRuntimeSlot = isAppDomain
      ? readShellRuntimeSlotCookie(path, cookieHeader)
      : null;
    const requestRuntimeSlot = previewHostHandle ?? explicitVmRoute?.runtimeSlot ?? (
      runtimeSelection.source === 'query'
        ? runtimeSelection.slot
        : cookieRuntimeSlot ?? runtimeSelection.slot
    );

    const isGatewayPath = isAppDomain && isAppDomainGatewayPath(path);
    const signupBillingHandoff = isAppDomain && isSignupBillingHandoff(c.req.url);
    const allowAuthShellUnroutedIdentity = shouldProxyAuthShellForUnroutedUser({
      isAppDomain,
      method: c.req.method,
      path,
    }) && (
      !legacyContainerRoutingEnabled ||
      isPlatformRuntimeShellPath(path) ||
      signupBillingHandoff
    );
    const publishableKey = appEnv.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    const authMode = path.startsWith('/sign-up') ? 'sign-up' : 'sign-in';
    const requestedRouteHandle = !explicitVmRoute && isAppDomain
      ? previewHostHandle ?? readAppDomainRouteCookie(path, cookieHeader)
      : null;

    const scopedBearer = apiAccessBearer(authHeader);
    let accessClaims;
    if (scopedBearer) {
      // Limit scoped identity to the exact public HTTP API paths, including SSE.
      if (!explicitVmRoute || !/^\/api\/v1\/(?:stream\/)?[a-z][a-zA-Z0-9._-]*$/.test(explicitVmRoute.upstreamPath)) {
        applyNoStoreHeaders(c);
        return c.json({ error: 'Unauthorized' }, 401);
      }
      try {
        accessClaims = await verifyLiveApiAccessJwt(db, scopedBearer, apiAccessKeys);
        if (!accessClaims) {
          applyNoStoreHeaders(c);
          return c.json({ error: 'Unauthorized' }, 401);
        }
      } catch (error: unknown) {
        logRouteError('runtime API token admission', error);
        return runtimeSubstrateUnavailableResponse(c, applyNoStoreHeaders);
      }
    }

    let identity: AppDomainIdentity | null = accessClaims && explicitVmRoute
      ? { handle: explicitVmRoute.handle, userId: accessClaims.sub, source: 'auth' }
      : await resolveAppDomainIdentity({
        authHeader,
        cookieHeader,
        clerkAuth,
        db,
        platformJwtSecret,
        legacyContainerRoutingEnabled,
        allowUnroutedClerkIdentity: Boolean(explicitVmRoute) || allowAuthShellUnroutedIdentity,
        requestedHandle: requestedRouteHandle,
        runtimeSlot: requestRuntimeSlot,
      });
    if (!identity && isAppDomain) {
      const mobileSessionHandle =
        readMobileAppSessionRoutingHandle(path, c.req.url) ??
        readMobileAppRouteCookie(path, cookieHeader);
      if (mobileSessionHandle) {
        identity = {
          handle: mobileSessionHandle,
          userId: '',
          source: 'mobile-session',
        };
      }
    }
    if (
      !identity &&
      explicitVmRoute &&
      explicitVmRouteHasCredentiallessCapability
    ) {
      identity = {
        handle: explicitVmRoute.handle,
        userId: '',
        source: 'static-route',
      };
    }
    if (!identity && isAppDomain && isAppDomainStaticAssetPath(path)) {
      const shellRouteHandle = readShellRouteCookie(path, cookieHeader);
      if (shellRouteHandle) {
        identity = {
          handle: shellRouteHandle,
          userId: '',
          source: 'static-route',
        };
      }
    }
    const pilotAppCapability = pilotCohortPolicy.status === 'enabled' && identity?.source === 'mobile-session'
      && isPilotAppCapabilityRequest(c.req.method, path, c.req.url, cookieHeader);
    if (pilotCohortPolicy.status !== 'disabled' && identity
      && !pilotAppCapability
      && !(explicitVmRoute && explicitVmRouteHasCredentiallessCapability && identity.source === 'static-route')
      && !isPilotCohortMember(pilotCohortPolicy, identity.userId)) {
      applyNoStoreHeaders(c);
      return c.json({ error: 'Access unavailable' }, pilotCohortPolicy.status === 'invalid' ? 503 : 403);
    }
    const isCookieRoutedShellAsset = Boolean(
      identity &&
      requestedRouteHandle &&
      identity.handle === requestedRouteHandle &&
      isAppDomain &&
      isAppDomainStaticAssetPath(path),
    );
    const shouldPersistShellRoute = Boolean(
      isAppDomain &&
      identity &&
      identity.source !== 'static-route' &&
      (
        requestedRouteHandle ||
        (!isGatewayPath && !isAppDomainStaticAssetPath(path))
      ),
    );

    // No session/JWT -- serve Clerk auth directly from the platform.
    if (!identity) {
      console.log(`[${isCodeDomain ? 'code' : 'app'}] no token path=${path}`);
      if (isAppDomain && isRabbitTemplateSessionPath(c.req.method, explicitVmRoute?.upstreamPath ?? path)) {
        applyNoStoreHeaders(c);
        return c.json({ error: 'Unauthorized' }, 401);
      }
      const routineChatTarget = isAppDomain && (c.req.method === 'GET' || c.req.method === 'HEAD')
        ? routineChatAuthReturnPath(c.req.url) : null;
      if (isAppDomain && allowAuthShellUnroutedIdentity && !routineChatTarget) {
        return proxyAuthShell(c, host, { redirectToBillingOnFailure: false });
      }
      if (isCodeDomain && isCodeDomainStaticAssetPath(path)) {
        applyNoStoreHeaders(c);
        return c.text('Unauthorized', 401);
      }
      if (isAppDomain && explicitVmRoute && isViteAppAssetPath(explicitVmRoute.upstreamPath)) {
        applyNoStoreHeaders(c);
        return c.text('Unauthorized', 401);
      }
      if (isAppDomain && isAppDomainStaticAssetPath(path)) {
        applyNoStoreHeaders(c);
        return c.text('Unauthorized', 401);
      }
      if (isGatewayPath && requestedRouteHandle) {
        applyNoStoreHeaders(c);
        return c.json({ error: 'Matrix computer unavailable', code: 'machine_unavailable' }, 410);
      }
      if (isGatewayPath) {
        return c.json({ error: 'Unauthorized' }, 401);
      }
      if (!publishableKey || !clerkAuth) {
        return c.text('Clerk publishable key not configured', 500);
      }
      const scriptNonce = randomBytes(16).toString('base64');
      applyAuthPageHeaders(c, scriptNonce, applyNoStoreHeaders);
      return c.html(getAuthPage(publishableKey, authMode, scriptNonce, routineChatTarget ?? buildPostAuthRedirectPath(c.req.url), appOrigin(appEnv), await freePlanPageOptions()));
    }

    if (isAppDomain && !accessClaims) {
      const handoff = await whatsappPrimaryHandoffResponse(c, { db,
        verifiedOwner: identity.source === 'auth' ? identity.userId : undefined });
      if (handoff) return handoff;
    }
    console.log(`[${isCodeDomain ? 'code' : 'app'}] verified request path=${path}`);
    if (isAppDomain && path === '/vm') {
      return c.redirect('/runtime');
    }
    if (isAppDomain && path.startsWith('/vm/') && !explicitVmRoute) {
      return c.text('Invalid Matrix OS computer', 400);
    }
    if (isAppDomain && explicitVmRoute) {
      if ((!identity.userId || identity.source === 'mobile-session' || identity.source === 'static-route') && !explicitVmRouteHasCredentiallessCapability) {
        applyNoStoreHeaders(c);
        return c.text('Unauthorized', 401);
      }
      let machine = await getActiveUserMachineByHandle(
        db,
        explicitVmRoute.handle,
        explicitVmRoute.runtimeSlot ?? (
          runtimeSelection.source === 'query' ? requestRuntimeSlot : undefined
        ),
      );
      if (!machine || !canRouteMachineOnPreviewHost(host, machine)
        || (accessClaims
          ? machine.clerkUserId !== accessClaims.sub
          : identity.userId && !canClerkUserAccessMachine(machine, identity.userId))) {
        applyNoStoreHeaders(c);
        return c.text('Matrix OS computer unavailable', 404);
      }
      const rabbitBrowserTarget = isRabbitTemplateBrowserBindingPath(c.req.method, explicitVmRoute.upstreamPath)
        ? c.req.header(CHAT_EXPECTED_TARGET_HEADER) : undefined;
      if (rabbitBrowserTarget !== undefined
        && (!authHeader?.startsWith('Bearer ') || !matchesRabbitTemplateBrowserTarget(rabbitBrowserTarget, identity, machine))) {
        applyNoStoreHeaders(c);
        return c.json({ error: 'Denied' }, 403);
      }
      if (accessClaims?.cmp && !accessClaims.cmp.includes(machine.runtimeSlot)) {
        await recordProxyComputerDenial(db, accessClaims, explicitVmRoute.upstreamPath, machine.runtimeSlot)
          .catch((error: unknown) => logRouteError('runtime API computer denial audit', error));
        applyNoStoreHeaders(c);
        return c.json({ error: 'Denied' }, 403);
      }
      if (pilotCohortPolicy.status === 'enabled' && !identity.userId
        && !isPilotCohortMember(pilotCohortPolicy, machine.clerkUserId)) {
        applyNoStoreHeaders(c);
        return c.json({ error: 'Access unavailable' }, 403);
      }
      const entitlement = await getRuntimeEntitlementDecisionForUser(
        db,
        machine.clerkUserId,
        appEnv,
        machine.runtimeSlot,
        machine.provisioningClass,
      );
      if (!entitlement.runtimeProxyAllowed) {
        const recovery = await maybeServeBillingRecoveryShell(
          c,
          host,
          identity,
          explicitVmRoute.upstreamPath,
          machine.runtimeSlot,
        );
        if (recovery) return recovery;
      }
      if (
        !entitlement.runtimeProxyAllowed &&
        !shouldProxyShellForBillingGate({
          isAppDomain,
          method: c.req.method,
          upstreamPath: explicitVmRoute.upstreamPath,
        })
      ) {
        applyNoStoreHeaders(c);
        return c.json({ error: 'Paid beta access required' }, 402);
      }
      const explicitWakeJson = prefersJsonWakeResponse(c.req.header('accept'), isAppDomainGatewayPath(explicitVmRoute.upstreamPath));
      const explicitWake = await prepareOnDemandUpstream({ c, db, substrates, machine, identity, applyNoStoreHeaders,
        respondWithJson: explicitWakeJson });
      if (explicitWake.kind === 'respond') return explicitWake.response;
      machine = explicitWake.machine;
      const qs = buildForwardedQueryString(c.req.url, APP_ASSET_ROUTE_OMITTED_QUERY_PARAMS);
      const resolution = substrates.resolveUpstream(machine, { path: explicitVmRoute.upstreamPath, queryString: qs });
      if (resolution.kind === 'substrate_unavailable') {
        return runtimeSubstrateUnavailableResponse(c, applyNoStoreHeaders);
      }
      if (resolution.kind === 'not_routable') {
        if (machine.substrate === 'owned' && machine.status !== 'enrolling') {
          return ownedOfflineResponse(c, explicitVmRoute.upstreamPath, machine.lastSeenAt);
        }
        if (isGatewayPath) {
          applyNoStoreHeaders(c);
          return c.json({
            error: 'VPS provisioning',
            status: machine.status,
          }, 503);
        }
        applyNoStoreHeaders(c);
        return c.html(getVpsBootPage({ status: machine.status }), 503);
      }
      if (explicitVmRoute.upstreamPath === '/api/auth/ws-token') {
        return issueWebSocketTokenResponse(c, identity, {
          clerkUserId: identity.userId,
          handle: machine.handle,
          runtimeSlot: machine.runtimeSlot,
        });
      }
      const { url: targetUrl, hostHeader } = resolution.upstream;
      const approvalProof = await authenticatedApprovalProxyProofs({ request: c.req.raw,
        method: c.req.method, path: explicitVmRoute.upstreamPath, handle: machine.handle,
        identity, platformSecret, machine, clerkAuth, ...browserProofOptions });
      if (!Array.isArray(approvalProof)) return c.json({ error: 'Approval request unavailable' }, approvalProof.status);
      const turnProof = await authenticatedPreviewDriveProxyProof({ request: c.req.raw,
        method: c.req.method, path: explicitVmRoute.upstreamPath, machine, identity, platformSecret });
      if (turnProof && typeof turnProof === 'object') return c.json({ error: 'Turn request unavailable' }, turnProof.status);
      const headers = buildForwardedProxyHeaders(c.req.header());
      if (rabbitBrowserTarget !== undefined) headers.delete(CHAT_EXPECTED_TARGET_HEADER);
      const consentError = await setGmailHostedConsentProof(headers, { request: c.req.raw, path: explicitVmRoute.upstreamPath,
        forwardedQuery: qs, target: machine, identity, secret: platformSecret });
      if (consentError) return c.json({ error: 'Gmail consent request unavailable' }, consentError.status);
      for (const proof of approvalProof) headers.set(browserApprovalProofHeader(proof), proof);
      if (typeof turnProof === 'string') headers.set(PREVIEW_DRIVE_TURN_PROOF_HEADER, turnProof);
      const rawCookie = scopedBearer || rabbitBrowserTarget !== undefined ? undefined : c.req.header('cookie');
      if (rawCookie) {
        const forwarded = rawCookie
          .split(';')
          .map((p) => p.trim())
          .filter((p) => p.startsWith('matrix_app_session__'))
          .join('; ');
        if (forwarded) headers.set('cookie', forwarded);
      }
      headers.set('host', hostHeader);
      headers.set('x-forwarded-host', host);
      headers.set('x-forwarded-proto', 'https');
      headers.set('accept-encoding', 'identity');
      // No `connection: close`: the customer VPS pool reuses warm TLS connections.
      // The gateway authorizes scoped API requests and capability-only native streams
      // and mobile actions with their own credentials.
      const runtimeToken = platformSecret && !scopedBearer && !explicitVmRouteHasNativeAppStreamCapability && !explicitVmRouteHasMobileActionCapability
        ? buildRuntimeAuthToken(machine, platformSecret) : undefined;
      if (scopedBearer) {
        // The gateway independently verifies the same scope-limited credential.
        headers.set('authorization', `Bearer ${scopedBearer}`);
      } else if (platformSecret && runtimeToken) {
        headers.set('authorization', `Bearer ${runtimeToken}`);
        if (identity.userId) {
          headers.set('x-platform-user-id', identity.userId);
          headers.set('x-platform-verified', buildRuntimeUserProof(machine, identity.userId, platformSecret));
          attachPlacementTicket(headers, c.req.method, explicitVmRoute.upstreamPath, identity, machine, platformSecret);
          const previewTerminalAccess = buildPreviewTerminalAccess({ machine, actorId: identity.userId,
            path: explicitVmRoute.upstreamPath, platformSecret });
          if (previewTerminalAccess) headers.set(PREVIEW_TERMINAL_ACCESS_HEADER, previewTerminalAccess);
        }
      }
      if (!scopedBearer && shouldMarkNativeAppSession(identity, authHeader, cookieHeader, platformJwtSecret)) {
        headers.set(NATIVE_APP_SESSION_PROXY_HEADER, '1');
        setVerifiedHumanDeviceProxyHeader(headers, identity, runtimeToken);
      }
      applyUpstreamCredentials(headers, resolution.upstream);

      try {
        const explicitBody = ['GET', 'HEAD'].includes(c.req.method) ? undefined : await c.req.blob();
        if (runtimeToken && explicitVmRoute.upstreamPath.startsWith('/api/rabbits/')) {
          await attachRabbitTemplateSessionProof(headers, { method: c.req.method, upstream: targetUrl,
            body: explicitBody, identity, machine, platformSecret });
        }
        if (platformSecret && !explicitVmRouteHasNativeAppStreamCapability && !explicitVmRouteHasMobileActionCapability) {
          await attachMissionWorkerAdmission(headers, c.req.method, explicitVmRoute.upstreamPath, explicitBody, identity, machine, platformSecret, accessClaims);
        }
        const sent = await sendWithAsleepRetry({ db, substrates, machine, identity, send: () => fetchRuntimeProxy(targetUrl, {
          signal: c.req.raw.signal,
          method: c.req.method,
          headers,
          redirect: 'manual',
          body: explicitBody,
          dispatcher: dispatcherForUpstream(resolution.upstream, customerVpsProxyDispatcher),
        } as RequestInit & { dispatcher: Agent }, proxyTimeoutMs,
        shouldReleaseRuntimeProxyTimeout(c.req.method, explicitVmRoute.upstreamPath)) });
        if (sent.kind === 'refuse') return wakeRefusalResponse(c, sent.decision, explicitWakeJson, applyNoStoreHeaders);
        const upstream = sent.response;
        if (upstream.status >= 500) logAppDomainUpstreamFailure('runtime', c, upstream.status, machine.handle);
        noteOwnerReachedRuntime(db, machine, identity);

        if (isOwnedTunnelDown(machine, upstream.status)) {
          await upstream.body?.cancel();
          return ownedOfflineResponse(c, explicitVmRoute.upstreamPath, machine.lastSeenAt);
        }
        const responseHeaders = sanitizeProxyResponseHeaders(upstream.headers);
        stripUpstreamCredentials(responseHeaders, resolution.upstream);
        if (scopedBearer || rabbitBrowserTarget !== undefined) {
          responseHeaders.delete('set-cookie');
          applyNoStoreResponseHeaders(responseHeaders);
          if (rabbitBrowserTarget !== undefined && explicitVmRoute.upstreamPath === '/api/system/info' && upstream.ok) {
            responseHeaders.set(CHAT_EXPECTED_TARGET_HEADER, rabbitBrowserTarget);
          }
          return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
        }
        scopeExplicitVmAppSessionCookie(responseHeaders, explicitVmRoute);
        applySandboxedAppAssetCorsHeaders(responseHeaders, explicitVmRoute.upstreamPath, c.req.header('origin'));
        applyAppDomainRuntimeAssetCacheHeaders(responseHeaders, explicitVmRoute.upstreamPath, c.req.url, upstream.status, upstream.headers.get('cache-control'));
        responseHeaders.append('set-cookie', buildShellRouteCookie(machine.handle));
        responseHeaders.append('set-cookie', buildShellRuntimeSlotCookie(machine.runtimeSlot));
        return await buildAppDomainProxyResponse({
          upstream,
          responseHeaders,
          path: explicitVmRoute.upstreamPath,
          handle: machine.handle,
          runtimeSlot: machine.runtimeSlot,
          platformSecret,
          assetRouteToken: readAppAssetRouteToken(c.req.url),
        });
      } catch (err: unknown) {
        logRouteError('app-domain explicit vps proxy', err);
        if (machine.substrate === 'owned') return ownedOfflineResponse(c, explicitVmRoute.upstreamPath, machine.lastSeenAt);
        return c.json({ error: 'VPS unreachable' }, 502);
      }
    }

    if (isAppDomain && (isIntegrationPath || isCustomMcpPath)) {
      c.set('platformUserId', identity.userId);
      c.set('platformHandle', identity.handle);
      return next();
    }

    if (isAppDomain && path === '/api/auth/ws-token') {
      return issueWebSocketTokenResponse(c, identity, {
        clerkUserId: identity.userId,
        handle: identity.handle,
        runtimeSlot: identity.runtimeSlot ?? requestRuntimeSlot,
      });
    }

    const servePlatformRuntimeShell = shouldServePlatformRuntimeShell({
      isAppDomain,
      path,
      userId: identity.userId,
      identitySource: identity.source,
    });
    if (servePlatformRuntimeShell) {
      return proxyAuthShell(c, host, { redirectToBillingOnFailure: false });
    }

    let runtimeSlot = identity.runtimeSlot ?? requestRuntimeSlot;
    let requestedActiveMachine: UserMachineRecord | undefined;
    let runningMachine = identity.userId
      ? await getAccessibleRunningUserMachineByClerkId(db, identity.userId, runtimeSlot)
      : await getRunningUserMachineByHandle(db, identity.handle);
    if (!runningMachine && identity.userId) {
      requestedActiveMachine = await getAccessibleActiveUserMachineByClerkId(db, identity.userId, runtimeSlot);
      // A sleeping on-demand runtime still takes the proxy path: the owner's request wakes it there.
      if (requestedActiveMachine && (takesOnDemandPath(requestedActiveMachine)
        || substrates.resolveUpstream(requestedActiveMachine, { path }).kind === 'upstream')) {
        runningMachine = requestedActiveMachine;
      } else if (!requestedActiveMachine) {
        const handleMachine = await getRunningUserMachineByHandle(db, identity.handle);
        if (handleMachine && canClerkUserAccessMachine(handleMachine, identity.userId)) {
          runningMachine = handleMachine;
        }
      }
    }
    if (runningMachine) {
      runtimeSlot = runningMachine.runtimeSlot;
    }
    if (pilotAppCapability && runningMachine && !isPilotCohortMember(pilotCohortPolicy, runningMachine.clerkUserId)) {
      applyNoStoreHeaders(c);
      return c.json({ error: 'Access unavailable' }, 403);
    }
    if ((runningMachine && !canRouteMachineOnPreviewHost(host, runningMachine))
      || (requestedActiveMachine && !canRouteMachineOnPreviewHost(host, requestedActiveMachine))) {
      applyNoStoreHeaders(c);
      return c.text('Matrix OS computer unavailable', 404);
    }
    const entitlement = runningMachine
      ? await getRuntimeEntitlementDecisionForUser(
        db,
        runningMachine.clerkUserId,
        appEnv,
        runningMachine.runtimeSlot,
        runningMachine.provisioningClass,
      )
      : requestedActiveMachine
        ? await getRuntimeEntitlementDecisionForUser(
          db,
          requestedActiveMachine.clerkUserId,
          appEnv,
          requestedActiveMachine.runtimeSlot,
          requestedActiveMachine.provisioningClass,
        )
        : getRuntimeEntitlementDecision(appEnv);
    if (runningMachine) {
      const qs = buildForwardedQueryString(c.req.url, APP_ASSET_ROUTE_OMITTED_QUERY_PARAMS);
      if (!entitlement.runtimeProxyAllowed) {
        const recovery = await maybeServeBillingRecoveryShell(
          c,
          host,
          identity,
          path,
          runningMachine.runtimeSlot,
        );
        if (recovery) return recovery;
      }
      if (
        !entitlement.runtimeProxyAllowed &&
        !shouldProxyShellForBillingGate({
          isAppDomain,
          method: c.req.method,
          upstreamPath: path,
        })
      ) {
        applyNoStoreHeaders(c);
        return c.json({ error: 'Paid beta access required' }, 402);
      }
      const sessionWakeJson = prefersJsonWakeResponse(c.req.header('accept'), isGatewayPath || isCodeDomain);
      const sessionWake = await prepareOnDemandUpstream({ c, db, substrates, machine: runningMachine, identity, applyNoStoreHeaders,
        respondWithJson: sessionWakeJson });
      if (sessionWake.kind === 'respond') return sessionWake.response;
      runningMachine = sessionWake.machine;
      const resolution = substrates.resolveUpstream(runningMachine, { path, queryString: qs });
      if (resolution.kind === 'substrate_unavailable') {
        return runtimeSubstrateUnavailableResponse(c, applyNoStoreHeaders);
      }
      if (resolution.kind === 'not_routable') {
        if (runningMachine.substrate === 'owned') return ownedOfflineResponse(c, path, runningMachine.lastSeenAt);
        return c.json({ error: 'VPS unreachable' }, 502);
      }
      if (isCodeDomain && runningMachine.substrate === 'owned') {
        applyNoStoreHeaders(c);
        return c.text('The code editor is not available for this computer yet', 404);
      }
      const { url: targetUrl, hostHeader } = resolution.upstream;
      const approvalProof = await authenticatedApprovalProxyProofs({ request: c.req.raw,
        method: c.req.method, path, handle: runningMachine.handle, identity, platformSecret, machine: runningMachine, clerkAuth, ...browserProofOptions });
      if (!Array.isArray(approvalProof)) return c.json({ error: 'Approval request unavailable' }, approvalProof.status);
      const turnProof = await authenticatedPreviewDriveProxyProof({ request: c.req.raw,
        method: c.req.method, path, machine: runningMachine, identity, platformSecret });
      if (turnProof && typeof turnProof === 'object') return c.json({ error: 'Turn request unavailable' }, turnProof.status);
      const body = ['GET', 'HEAD'].includes(c.req.method) ? undefined : await c.req.blob();
      const headers = isCodeDomain
        ? buildCodeDomainProxyHeaders(
            c.req.header(),
            host,
            platformSecret ? buildRuntimeAuthToken(runningMachine, platformSecret) : undefined,
          )
        : buildForwardedProxyHeaders(c.req.header());
      if (!isCodeDomain) {
        for (const proof of approvalProof) headers.set(browserApprovalProofHeader(proof), proof);
        if (typeof turnProof === 'string') headers.set(PREVIEW_DRIVE_TURN_PROOF_HEADER, turnProof);
        const rawCookie = c.req.header('cookie');
        if (rawCookie) {
          const forwarded = rawCookie
            .split(';')
            .map((p) => p.trim())
            .filter((p) => p.startsWith('matrix_app_session__'))
            .join('; ');
          if (forwarded) headers.set('cookie', forwarded);
        }
        headers.set('host', hostHeader);
        headers.set('x-forwarded-host', host);
        headers.set('x-forwarded-proto', 'https');
        headers.set('accept-encoding', 'identity');
        // No `connection: close`: the customer VPS pool reuses warm TLS connections.
      }
      const runtimeToken = platformSecret && !pilotAppCapability
        ? buildRuntimeAuthToken(runningMachine, platformSecret) : undefined;
      if (platformSecret && runtimeToken) {
        headers.set('authorization', `Bearer ${runtimeToken}`);
        const platformUserId =
          identity.source === 'static-route' ? runningMachine.clerkUserId : identity.userId;
        if (platformUserId) {
          headers.set('x-platform-user-id', platformUserId);
          if (identity.source !== 'mobile-session' && identity.source !== 'static-route') {
            headers.set('x-platform-verified', buildRuntimeUserProof(runningMachine, platformUserId, platformSecret));
            attachPlacementTicket(headers, c.req.method, path, identity, runningMachine, platformSecret);
            if (isAppDomain) await attachMissionWorkerAdmission(headers, c.req.method, path, body, identity, runningMachine, platformSecret);
            const previewTerminalAccess = buildPreviewTerminalAccess({ machine: runningMachine,
              actorId: platformUserId, path, platformSecret });
            if (previewTerminalAccess) headers.set(PREVIEW_TERMINAL_ACCESS_HEADER, previewTerminalAccess);
          }
        }
      }
      if (isAppDomain && shouldMarkNativeAppSession(identity, authHeader, cookieHeader, platformJwtSecret)) {
        headers.set(NATIVE_APP_SESSION_PROXY_HEADER, '1');
        setVerifiedHumanDeviceProxyHeader(headers, identity, runtimeToken);
      }
      withholdValidatorsBesideLogin(headers, identity, cookieHeader);
      applyUpstreamCredentials(headers, resolution.upstream);

      try {
        if (isAppDomain && runtimeToken && path.startsWith('/api/rabbits/')) {
          await attachRabbitTemplateSessionProof(headers, { method: c.req.method, upstream: targetUrl,
            body, identity, machine: runningMachine, platformSecret });
        }
        const sent = await sendWithAsleepRetry({ db, substrates, machine: runningMachine, identity, send: () => fetchRuntimeProxy(targetUrl, {
          signal: c.req.raw.signal,
          method: c.req.method,
          headers,
          redirect: 'manual',
          body,
          dispatcher: dispatcherForUpstream(resolution.upstream, customerVpsProxyDispatcher),
        } as RequestInit & { dispatcher: Agent }, proxyTimeoutMs,
        shouldReleaseRuntimeProxyTimeout(c.req.method, path)) });
        if (sent.kind === 'refuse') return wakeRefusalResponse(c, sent.decision, sessionWakeJson, applyNoStoreHeaders);
        const upstream = sent.response;
        if (isAppDomain && upstream.status >= 500) {
          logAppDomainUpstreamFailure('runtime', c, upstream.status, runningMachine.handle);
        }
        noteOwnerReachedRuntime(db, runningMachine, identity);
        if (isCodeDomain && upstream.status >= 500) {
          logCodeDomainUpstreamFailure({
            handle: runningMachine.handle,
            runtimeSlot: runningMachine.runtimeSlot,
            publicIPv4: runningMachine.publicIPv4,
            path,
            status: upstream.status,
          });
        }

        if (isOwnedTunnelDown(runningMachine, upstream.status)) {
          await upstream.body?.cancel();
          return ownedOfflineResponse(c, path, runningMachine.lastSeenAt);
        }
        const responseHeaders = sanitizeProxyResponseHeaders(upstream.headers);
        stripUpstreamCredentials(responseHeaders, resolution.upstream);
        applySandboxedAppAssetCorsHeaders(responseHeaders, path, c.req.header('origin'));
        if ((identity.source === 'static-route' || isCookieRoutedShellAsset) && isAppDomainStaticAssetPath(path)) {
          applyCookieRoutedShellAssetCacheHeaders(responseHeaders);
        }
        applyAppDomainRuntimeAssetCacheHeaders(responseHeaders, path, c.req.url, upstream.status, upstream.headers.get('cache-control'));
        const refused = isolateAppDocumentBesideLogin(upstream.status, responseHeaders, identity, cookieHeader);
        if (refused) return refused;
        if (identity.source === 'mobile-session') {
          const routeCookie = buildAppRouteCookie(runningMachine.handle, path);
          if (routeCookie) responseHeaders.append('set-cookie', routeCookie);
        }
        if (shouldPersistShellRoute) {
          responseHeaders.append('set-cookie', buildShellRouteCookie(runningMachine.handle));
          responseHeaders.append('set-cookie', buildShellRuntimeSlotCookie(runningMachine.runtimeSlot));
        }
        if (isCodeDomain) await renewCodeSession(responseHeaders, identity, { handle: runningMachine.handle, runtimeSlot });

        if (isAppDomain) {
          return await buildAppDomainProxyResponse({
            upstream,
            responseHeaders,
            path,
            handle: runningMachine.handle,
            runtimeSlot: runningMachine.runtimeSlot,
            platformSecret,
            assetRouteToken: readAppAssetRouteToken(c.req.url),
          });
        }
        return new Response(upstream.body, {
          status: upstream.status,
          headers: responseHeaders,
        });
      } catch (err: unknown) {
        logRouteError(isCodeDomain ? 'code-domain vps proxy' : 'app-domain vps proxy', err);
        if (runningMachine.substrate === 'owned') return ownedOfflineResponse(c, path, runningMachine.lastSeenAt);
        return c.json({ error: 'VPS unreachable' }, 502);
      }
    }

    const activeMachine = requestedActiveMachine ?? (identity.userId
      ? await getAccessibleActiveUserMachineByClerkId(db, identity.userId, runtimeSlot)
      : await getActiveUserMachineByHandle(db, identity.handle));
    if (activeMachine) {
      if (!canRouteMachineOnPreviewHost(host, activeMachine)) {
        applyNoStoreHeaders(c);
        return c.text('Matrix OS computer unavailable', 404);
      }
      if (!entitlement.runtimeProxyAllowed) {
        const recovery = await maybeServeBillingRecoveryShell(
          c,
          host,
          identity,
          path,
          activeMachine.runtimeSlot,
        );
        if (recovery) return recovery;
      }
      if (
        !entitlement.runtimeProxyAllowed &&
        !shouldProxyShellForBillingGate({
          isAppDomain,
          method: c.req.method,
          upstreamPath: path,
        })
      ) {
        applyNoStoreHeaders(c);
        return c.json({ error: 'Paid beta access required' }, 402);
      }
      if (isCodeDomain || isGatewayPath) {
        applyNoStoreHeaders(c);
        return c.json({
          error: 'VPS provisioning',
          status: activeMachine.status,
        }, 503);
      }
      // A failed build never boots: the onboarding shell shows provisioning_failed
      // with its retry, which the boot page would make unreachable forever.
      // Primary only: the onboarding shell reads and retries the primary journey.
      if (
        activeMachine.runtimeSlot === 'primary' &&
        isFailedRuntimeBuild(activeMachine, new Date()) &&
        shouldProxyAuthShellForUnroutedUser({ isAppDomain, method: c.req.method, path })
      ) {
        return proxyAuthShell(c, host);
      }
      applyNoStoreHeaders(c);
      return c.html(getVpsBootPage({ status: activeMachine.status }), 503);
    }

    if (signupBillingHandoff) {
      return proxyAuthShell(c, host, { redirectToBillingOnFailure: false });
    }

    if (previewHandleFromHost(host)) {
      applyNoStoreHeaders(c);
      return c.text('Matrix OS computer unavailable', 404);
    }

    if (!legacyContainerRoutingEnabled) {
      applyNoStoreHeaders(c);
      if (isCodeDomain || isGatewayPath) {
        return c.json({ error: 'Matrix computer unavailable' }, 503);
      }
      if (allowAuthShellUnroutedIdentity && identity.handle === '') {
        return proxyAuthShell(c, host);
      }
      return c.html(getNoContainerPage(), 503);
    }

    const record = await getContainer(db, identity.handle);
    if (!record) return c.html(getNoContainerPage());
    if (pilotAppCapability && !isPilotCohortMember(pilotCohortPolicy, record.clerkUserId)) {
      applyNoStoreHeaders(c);
      return c.json({ error: 'Access unavailable' }, 403);
    }

    if (!entitlement.runtimeProxyAllowed) {
      const recovery = await maybeServeBillingRecoveryShell(c, host, identity, path);
      if (recovery) return recovery;
    }
    if (
      !entitlement.runtimeProxyAllowed &&
      !shouldProxyShellForBillingGate({
        isAppDomain,
        method: c.req.method,
        upstreamPath: path,
      })
    ) {
      applyNoStoreHeaders(c);
      return c.json({ error: 'Paid beta access required' }, 402);
    }

    if (record.status === 'stopped') {
      try {
        await orchestrator.start(record.handle);
      } catch (err: unknown) {
        logRouteError('app-domain container start', err);
        return c.json({ error: 'Failed to wake container' }, 503);
      }
    }

    await updateLastActive(db, record.handle);

    const qs = buildForwardedQueryString(c.req.url, APP_ASSET_ROUTE_OMITTED_QUERY_PARAMS);
    const targetPort = isCodeDomain ? codeServerPort : (isGatewayPath || path === '/apps' || path.startsWith('/apps/')) ? 4000 : 3000;
    const approvalProof = await authenticatedApprovalProxyProofs({ request: c.req.raw,
      method: c.req.method, path, handle: record.handle, identity, platformSecret, machine: undefined, clerkAuth, browserApprovalsEnabled: false });
    if (!Array.isArray(approvalProof)) return c.json({ error: 'Approval request unavailable' }, approvalProof.status);
    const body = ['GET', 'HEAD'].includes(c.req.method) ? undefined : await c.req.blob();
    const headers = isCodeDomain
      ? buildCodeDomainProxyHeaders(
          c.req.header(),
          host,
          platformSecret ? buildPlatformVerificationToken(record.handle, platformSecret) : undefined,
        )
      : new Headers();
    if (!isCodeDomain) {
      for (const [key, value] of Object.entries(c.req.header())) {
        if (shouldForwardProxyHeader(key, value)) {
          headers.set(key, value);
        }
      }
      for (const proof of approvalProof) headers.set(browserApprovalProofHeader(proof), proof);
    }
    // Forward only the app-session cookies (spec 063). Clerk and other
    // cookies are stripped because gateway auth goes via the bearer token
    // set below; forwarding them would leak the user's Clerk session into
    // the container process.
    if (!isCodeDomain) {
      const rawCookie = c.req.header('cookie');
      if (rawCookie) {
        const forwarded = rawCookie
          .split(';')
          .map((p) => p.trim())
          .filter((p) => p.startsWith('matrix_app_session__'))
          .join('; ');
        if (forwarded) headers.set('cookie', forwarded);
      }
      headers.set('x-forwarded-host', host);
      headers.set('x-forwarded-proto', 'https');
      headers.set('accept-encoding', 'identity');
      headers.set('connection', 'close');
    }
    const runtimeToken = platformSecret && isAppDomain && !pilotAppCapability
      ? buildPlatformVerificationToken(record.handle, platformSecret) : undefined;
    if (platformSecret && runtimeToken) {
      headers.set('authorization', `Bearer ${runtimeToken}`);
      const platformUserId =
        identity.source === 'static-route' ? record.clerkUserId : identity.userId;
      if (platformUserId) {
        headers.set('x-platform-user-id', platformUserId);
        if (identity.source !== 'mobile-session' && identity.source !== 'static-route') {
          headers.set('x-platform-verified', buildPlatformUserProof(record.handle, platformUserId, platformSecret));
          attachPlacementTicket(headers, c.req.method, path, identity, { handle: record.handle, runtimeSlot: 'primary', clerkUserId: record.clerkUserId }, platformSecret);
        }
      }
    }
    if (isAppDomain && shouldMarkNativeAppSession(identity, authHeader, cookieHeader, platformJwtSecret)) {
      headers.set(NATIVE_APP_SESSION_PROXY_HEADER, '1');
      setVerifiedHumanDeviceProxyHeader(headers, identity, runtimeToken);
    }
    withholdValidatorsBesideLogin(headers, identity, cookieHeader);

    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const endpoint = await resolveContainerEndpoint(docker, db, record.handle, record.containerId);
      if (!endpoint) {
        console.warn(
          `[platform] session-domain proxy unresolved handle=${record.handle} attempt=${attempt + 1} path=${path} targetPort=${targetPort}`,
        );
        return c.json({ error: 'Container unreachable' }, 502);
      }

      const targetUrl = `http://${endpoint.host}:${targetPort}${path}${qs}`;
      try {
        const upstream = await fetchRuntimeProxy(targetUrl, {
          signal: c.req.raw.signal,
          method: c.req.method,
          headers,
          redirect: 'manual',
          body,
          dispatcher: containerProxyDispatcher,
        } as RequestInit & { dispatcher: Agent }, proxyTimeoutMs,
        shouldReleaseRuntimeProxyTimeout(c.req.method, path));
        if (isAppDomain && upstream.status >= 500) {
          logAppDomainUpstreamFailure('runtime', c, upstream.status, record.handle);
        }

        const responseHeaders = sanitizeProxyResponseHeaders(upstream.headers);
        applySandboxedAppAssetCorsHeaders(responseHeaders, path, c.req.header('origin'));
        if ((identity.source === 'static-route' || isCookieRoutedShellAsset) && isAppDomainStaticAssetPath(path)) {
          applyCookieRoutedShellAssetCacheHeaders(responseHeaders);
        }
        applyAppDomainRuntimeAssetCacheHeaders(responseHeaders, path, c.req.url, upstream.status, upstream.headers.get('cache-control'));
        const refused = isolateAppDocumentBesideLogin(upstream.status, responseHeaders, identity, cookieHeader);
        if (refused) return refused;
        if (identity.source === 'mobile-session') {
          const routeCookie = buildAppRouteCookie(record.handle, path);
          if (routeCookie) responseHeaders.append('set-cookie', routeCookie);
        }
        if (shouldPersistShellRoute) {
          responseHeaders.append('set-cookie', buildShellRouteCookie(record.handle));
          responseHeaders.append('set-cookie', buildShellRuntimeSlotCookie('primary'));
        }
        if (isCodeDomain) await renewCodeSession(responseHeaders, identity, { handle: record.handle });

        if (isAppDomain) {
          return await buildAppDomainProxyResponse({
            upstream,
            responseHeaders,
            path,
            handle: record.handle,
            runtimeSlot: 'primary',
            platformSecret,
            assetRouteToken: readAppAssetRouteToken(c.req.url),
          });
        }
        return new Response(upstream.body, {
          status: upstream.status,
          headers: responseHeaders,
        });
      } catch (err: unknown) {
        lastErr = err;
        const routeName = isCodeDomain ? 'code-domain' : 'app-domain';
        console.warn(
          `[platform] ${routeName} proxy retry attempt=${attempt + 1} handle=${record.handle} target=${targetUrl} source=${endpoint.source} containerId=${endpoint.containerId ?? 'null'} error=${describeError(err)}`,
        );
      }
    }

    logRouteError(isCodeDomain ? 'code-domain proxy' : 'app-domain proxy', lastErr);
    return c.json({ error: 'Container unreachable' }, 502);
  };
}
