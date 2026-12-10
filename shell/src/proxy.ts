import { clerkMiddleware } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { isPilotCohortMember, loadPilotCohortPolicy } from '@matrix-os/contracts';
import { canPilotPlatformActorAccessShell, isPublicPilotShellPath } from './lib/pilot-cohort-access';
import {
  MATRIX_NATIVE_APP_SESSION_HEADER,
  MATRIX_PLATFORM_SESSION_HEADER,
} from "./lib/platform-session";
import {
  isGatewayProxyPath,
  isPlatformMobileAppSessionRequest,
  isPublicShellPath,
  isSignUpShellPath,
  resolveCompletedSignupRedirect,
} from "./lib/proxy-routes";
import { getConfiguredAppOrigin, getPublicOrigin } from "./lib/public-origin";
import { withClerkPublicOrigin } from "./lib/clerk-proxy-origin";
import {
  canPlatformUserAccessShell,
  isPlatformBearerValid,
} from "./lib/platform-preview-access";

const gatewayUrl = process.env.GATEWAY_URL ?? "http://localhost:4000";
const authToken = process.env.MATRIX_AUTH_TOKEN;
const expectedClerkUserId = process.env.MATRIX_CLERK_USER_ID;
const platformUpgradeToken = process.env.UPGRADE_TOKEN;
const configuredSignInUrl = process.env.NEXT_PUBLIC_CLERK_SIGN_IN_URL;
const selfHostedMode = process.env.MATRIX_SELF_HOSTED === "1";
const pilotCohort = loadPilotCohortPolicy(process.env);

function pilotAccessUnavailable(status: 403 | 503): NextResponse {
  return new NextResponse('Access unavailable', { status, headers: { 'Cache-Control': 'no-store' } });
}

interface ProxyRequestLike {
  headers: Headers;
  nextUrl: {
    host: string;
    pathname: string;
    protocol: string;
    search: string;
  };
}

// Direct path check instead of Clerk's createRouteMatcher -- in Next 16's
// proxy.ts runtime, createRouteMatcher has been observed to return false for
// paths it should match, causing gateway-bound requests (/api/*, /files/*,
// /apps/*) to fall through to the 404 page instead of being rewritten to the
// gateway.
function isGatewayProxy(request: ProxyRequestLike): boolean {
  return isGatewayProxyPath(request.nextUrl.pathname);
}

function rewriteGatewayRequest(request: ProxyRequestLike) {
  const { pathname } = request.nextUrl;
  const target = pathname.startsWith("/gateway/")
    ? pathname.replace("/gateway", "")
    : pathname;
  const url = new URL(target + request.nextUrl.search, gatewayUrl);
  const headers = new Headers(request.headers);
  if (authToken) {
    headers.set("Authorization", `Bearer ${authToken}`);
  }
  return NextResponse.rewrite(url, { request: { headers } });
}

function completedSignupResponse(request: ProxyRequestLike): NextResponse {
  const publicOrigin = getConfiguredAppOrigin();
  if (!publicOrigin) {
    console.error("[auth] completed signup recovery unavailable: app origin is not configured");
    return new NextResponse("Matrix OS authentication unavailable", { status: 503 });
  }
  const redirectPath = resolveCompletedSignupRedirect(request.nextUrl.search, publicOrigin);
  console.info("[auth] recovered completed signup");
  return NextResponse.redirect(new URL(redirectPath, publicOrigin), 303);
}

function platformVerifiedResponse(request: ProxyRequestLike): NextResponse | null {
  const requestHeaders = new Headers(request.headers);
  const platformAuthHeader = request.headers.get("authorization");
  const platformBearer = platformAuthHeader?.startsWith("Bearer ")
    ? platformAuthHeader.slice(7)
    : null;
  if (!isPlatformBearerValid(platformBearer, platformUpgradeToken)) {
    return null;
  }

  const platformUserId = request.headers.get("x-platform-user-id");
  const platformUserProof = request.headers.get("x-platform-verified");
  if (!canPilotPlatformActorAccessShell({ policy: pilotCohort, userId: platformUserId,
    proof: platformUserProof, token: platformUpgradeToken })) {
    return pilotAccessUnavailable(403);
  }
  const mobileAppSessionRequest = isPlatformMobileAppSessionRequest(
    request.nextUrl.pathname,
    request.nextUrl.search,
    request.headers.get("cookie"),
  );
  if (!mobileAppSessionRequest && !canPlatformUserAccessShell({
    expectedOwnerId: expectedClerkUserId,
    platformUserId,
    platformUserProof,
    platformToken: platformUpgradeToken,
    handle: process.env.MATRIX_HANDLE,
    runtimeSlot: process.env.MATRIX_RUNTIME_SLOT,
  })) {
    return new NextResponse("Forbidden: you do not own this instance", {
      status: 403,
    });
  }

  if (isSignUpShellPath(request.nextUrl.pathname)) {
    return completedSignupResponse(request);
  }

  if (isGatewayProxy(request)) {
    return rewriteGatewayRequest(request);
  }

  const nativeAppSession = requestHeaders.get(MATRIX_NATIVE_APP_SESSION_HEADER)?.trim() === "1";
  requestHeaders.delete(MATRIX_NATIVE_APP_SESSION_HEADER);
  requestHeaders.delete(MATRIX_PLATFORM_SESSION_HEADER);
  requestHeaders.set(MATRIX_PLATFORM_SESSION_HEADER, nativeAppSession ? "native" : "platform");
  return NextResponse.next({ request: { headers: requestHeaders } });
}

// Clerk handler for authenticated routes
const withClerk = clerkMiddleware(async (auth, request) => {
  const publicPath = pilotCohort.status === 'enabled'
    ? isPublicPilotShellPath(request.nextUrl.pathname)
    : isPublicShellPath(request.nextUrl.pathname, request.nextUrl.search);
  if (pilotCohort.status === 'enabled') {
    const { userId } = await auth();
    if ((userId || isSignUpShellPath(request.nextUrl.pathname))
      && !isPilotCohortMember(pilotCohort, userId)) return pilotAccessUnavailable(403);
  }
  // Clerk normally performs this navigation in the browser after signup. If
  // that one-shot redirect is interrupted, Clerk has already established the
  // session and its <SignUp> component renders nothing. Recover at the request
  // boundary for both the verification POST and later page reloads.
  if (isSignUpShellPath(request.nextUrl.pathname)) {
    const { userId } = await auth();
    if (!userId) return NextResponse.next();
    return completedSignupResponse(request);
  }

  // Layer 1: Clerk authentication (skip public routes)
  if (!publicPath) {
    const { userId } = await auth();
    if (!userId) {
      const publicOrigin = getPublicOrigin(request);
      const signInUrl = new URL(configuredSignInUrl ?? "/sign-in", publicOrigin);
      const redirectUrl = new URL(
        `${request.nextUrl.pathname}${request.nextUrl.search}`,
        publicOrigin,
      );
      signInUrl.searchParams.set("redirect_url", redirectUrl.toString());
      return NextResponse.redirect(signInUrl);
    }
  }

  // Layer 2: Owner verification -- fail closed when configured (skip public routes)
  if (expectedClerkUserId && !publicPath) {
    const { userId } = await auth();
    if (userId !== expectedClerkUserId) {
      return new NextResponse("Forbidden: you do not own this instance", {
        status: 403,
      });
    }
  }

  // Proxy gateway API and file requests
  if (isGatewayProxy(request)) {
    return rewriteGatewayRequest(request);
  }

  return NextResponse.next();
});

export function proxy(
  request: Parameters<typeof withClerk>[0],
  event: Parameters<typeof withClerk>[1],
) {
  if (pilotCohort.status === 'invalid') return pilotAccessUnavailable(503);
  if (pilotCohort.status === 'enabled' && selfHostedMode) return pilotAccessUnavailable(503);
  // E2E screenshot tests run against `next start`, which always serves the
  // built app with production semantics. Use the explicit bypass flag alone so
  // screenshot runs can skip auth without depending on NODE_ENV.
  if (pilotCohort.status === 'disabled' && process.env.E2E_TEST_BYPASS === "1") {
    if (isGatewayProxy(request)) {
      return rewriteGatewayRequest(request);
    }
    return NextResponse.next();
  }
  // Standalone installs are protected at the local reverse proxy layer
  // (nginx Basic Auth by default). The shell still injects the internal gateway
  // bearer for same-origin API/file/WebSocket requests.
  if (selfHostedMode) {
    // An owned computer (spec 2707) is also reached through the platform, which
    // presents this machine's own bearer and a signed user proof. Those
    // requests, including native app sessions, take the platform-verified path.
    if (process.env.MATRIX_SUBSTRATE === "owned") {
      const ownedPlatformResponse = platformVerifiedResponse(request);
      if (ownedPlatformResponse) return ownedPlatformResponse;
    }
    if (
      request.headers.has(MATRIX_NATIVE_APP_SESSION_HEADER) ||
      request.headers.has(MATRIX_PLATFORM_SESSION_HEADER)
    ) {
      return new NextResponse("Forbidden", { status: 403 });
    }
    if (isGatewayProxy(request)) {
      return rewriteGatewayRequest(request);
    }
    return NextResponse.next();
  }
  // Platform already verified the Clerk session. Handle this before invoking
  // Clerk so customer VPS shells do not require CLERK_SECRET_KEY.
  const platformResponse = platformVerifiedResponse(request);
  if (platformResponse) {
    return platformResponse;
  }
  if (
    request.headers.has(MATRIX_NATIVE_APP_SESSION_HEADER) ||
    request.headers.has(MATRIX_PLATFORM_SESSION_HEADER)
  ) {
    return new NextResponse("Forbidden", { status: 403 });
  }
  if (
    (pilotCohort.status === 'enabled' ? isPublicPilotShellPath(request.nextUrl.pathname)
      : isPublicShellPath(request.nextUrl.pathname, request.nextUrl.search)) &&
    !isSignUpShellPath(request.nextUrl.pathname)
  ) {
    return NextResponse.next();
  }
  // All requests -- including gateway-proxy paths -- flow through Clerk so the
  // admin bearer token is never injected onto an unauthenticated request. The
  // platform-verified fast-path above covers the pre-authenticated
  // backend-to-backend case.
  return withClerkPublicOrigin(request, () => withClerk(request, event));
}

export const config = {
  matcher: [
    "/gateway/:path*",
    "/icons/:path*",
    "/files/:path*",
    "/modules/:path*",
    "/apps/:path*",
    "/api/:path*",
    "/trpc/:path*",
    "/ws",
    "/ws/:path*",
    "/((?!_next|.*\\..*).*)",
  ],
};
