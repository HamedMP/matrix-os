import { postHogRestSignInReturn } from "./integration-public-path.js";
import { BotInteractionIdSchema, CanonicalChatIdSchema, RoutineActionIdSchema } from "@matrix-os/contracts";
import { slackLinkReturnTarget } from "./slack/link-return.js";
import { matrixOAuthSignInReturn } from "./integration-public-path.js";
import { RuntimeSlotSchema } from './customer-vps-schema.js';

export const PLATFORM_SHELL_ASSET_PREFIX = '/__platform-shell';
const PLATFORM_SHELL_DEPLOYMENT_PREFIX = `${PLATFORM_SHELL_ASSET_PREFIX.slice(1)}-`;
const MAX_SIGNUP_BILLING_HANDOFF_URL_LENGTH = 4_096;

const PLATFORM_SHELL_PUBLIC_ASSET_PATHS = [
  '/agents/claude-code.svg',
  '/agents/codex.svg',
  '/agents/cursor.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/logo-rabbit.png',
  '/manifest.json',
  '/matrix-logo.svg',
  '/og.png',
  '/runtime-shell-backdrop.webp',
  '/wallpapers/matrix-dawn.webp',
  '/wallpapers/matrix-dusk.webp',
  '/wallpapers/matrix-night.webp',
  '/wallpapers/moraine-lake.jpg',
] as const;

export function isPlatformShellAssetNamespacePath(path: string): boolean {
  return path === PLATFORM_SHELL_ASSET_PREFIX || path.startsWith(`${PLATFORM_SHELL_ASSET_PREFIX}/`);
}

export function getPlatformShellAssetUpstreamPath(path: string): string | null {
  if (!isPlatformShellAssetNamespacePath(path)) return null;
  const upstreamPath = path.slice(PLATFORM_SHELL_ASSET_PREFIX.length);
  let decodedPath = upstreamPath;
  for (let decodePass = 0; decodePass < 4; decodePass += 1) {
    try {
      const nextDecodedPath = decodeURIComponent(decodedPath);
      if (
        nextDecodedPath.includes('\\') ||
        nextDecodedPath.includes('\0') ||
        nextDecodedPath.split('/').some((segment) => segment === '.' || segment === '..')
      ) {
        return null;
      }
      if (nextDecodedPath === decodedPath) break;
      if (decodePass === 3) return null;
      decodedPath = nextDecodedPath;
    } catch (err: unknown) {
      if (!(err instanceof URIError)) {
        console.warn(
          '[platform] Unexpected platform shell asset path decode failure:',
          err instanceof Error ? err.name : typeof err,
        );
      }
      return null;
    }
  }
  if (
    (upstreamPath.startsWith('/_next/static/') && upstreamPath.length > '/_next/static/'.length) ||
    PLATFORM_SHELL_PUBLIC_ASSET_PATHS.some((assetPath) => assetPath === upstreamPath)
  ) {
    return upstreamPath;
  }
  return null;
}

type RuntimeSlotSource = 'query' | 'default';

export interface RuntimeSlotSelection {
  slot: string;
  source: RuntimeSlotSource;
}

export function readRuntimeSlotSelection(rawUrl: string): RuntimeSlotSelection {
  try {
    const querySlot = new URL(rawUrl, 'https://app.matrix-os.com').searchParams.get('runtime');
    if (querySlot && RuntimeSlotSchema.safeParse(querySlot).success) {
      return { slot: querySlot, source: 'query' };
    }
  } catch (err: unknown) {
    console.warn('[platform] Failed to parse runtime slot URL:', err instanceof Error ? err.message : String(err));
  }
  return { slot: 'primary', source: 'default' };
}

export function readRuntimeSlot(rawUrl: string): string {
  return readRuntimeSlotSelection(rawUrl).slot;
}

export function normalizeDeviceReturnPath(value: string | null): string | null {
  if (!value || value.length > 2048 || !value.startsWith('/') || value.startsWith('//')) {
    return null;
  }
  try {
    const url = new URL(value, 'https://app.matrix-os.com');
    if (url.origin !== 'https://app.matrix-os.com' || url.pathname !== '/auth/device') return null;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch (err: unknown) {
    console.warn('[platform] Failed to normalize device return path:', err instanceof Error ? err.message : String(err));
    return null;
  }
}

export function buildForwardedQueryString(rawUrl: string, omittedParams: readonly string[] = []): string {
  const queryStart = rawUrl.indexOf('?');
  if (queryStart === -1) return '';
  // Browser HTTP requests do not include fragments, but synthetic proxy tests
  // may pass raw URLs with hashes; never forward fragment text as query data.
  const hashStart = rawUrl.indexOf('#', queryStart);
  const rawQuery = rawUrl.slice(queryStart + 1, hashStart === -1 ? undefined : hashStart);
  const forwarded = rawQuery
    .split('&')
    .filter((part) => {
      if (!part) return false;
      const rawKey = part.split('=', 1)[0] ?? '';
      // Decode the key before filtering so encoded variants such as
      // `%72untime=staging` cannot leak the platform-only runtime selector to
      // a customer VPS.
      const parsedKey = new URLSearchParams(`${rawKey}=`).keys().next().value ?? rawKey;
      return parsedKey !== 'runtime' && !omittedParams.includes(parsedKey);
    })
    .join('&');
  return forwarded ? `?${forwarded}` : '';
}

const AUTH_PAGE_PATH = /^\/sign-(?:in|up)(?:\/.*)?$/;
const ROUTINE_SOURCE_CHAT_PATH = /^\/vm\/[a-z0-9][a-z0-9-]{0,62}$/;
const ROUTINE_CONFIRMATION_PATH = /^\/vm\/[a-z0-9][a-z0-9-]{0,62}\/routine-cli\/confirm$/;

/** Preserve a local navigation selector only; the Gateway still authorizes the actual decision. */
function routineActionReturnTarget(value: string | null): string | null {
  if (!value || value.length > 2048 || /[#\s\\]/.test(value)) return null;
  const queryStart = value.indexOf("?");
  if (queryStart < 0 || !ROUTINE_CONFIRMATION_PATH.test(value.slice(0, queryStart))) return null;
  const params = new URLSearchParams(value.slice(queryStart + 1));
  const selectors = params.has("originChat") || params.has("interaction")
    ? [["originChat", CanonicalChatIdSchema], ["interaction", BotInteractionIdSchema]] as const
    : [["challenge", RoutineActionIdSchema]] as const;
  if ([...params.keys()].some(key => key !== "runtime" && !selectors.some(([selector]) => key === selector))
    || selectors.some(([selector, schema]) => {
      const values = params.getAll(selector);
      return values.length !== 1 || !schema.safeParse(values[0]).success;
    }) || !hasValidRoutineRuntime(params)) return null;
  return value;
}

function hasValidRoutineRuntime(params: URLSearchParams): boolean {
  const slots = params.getAll("runtime");
  return slots.length === 0 || slots.length === 1 && RuntimeSlotSchema.safeParse(slots[0]).success;
}

/** Preserve a validated relative navigation target through sign-in. */
export function routineChatAuthReturnPath(rawUrl: string): string | null {
  if (/[#\s\\]/.test(rawUrl)) return null;
  const url = URL.parse(rawUrl, "https://app.matrix-os.com");
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
  const redirects = url.searchParams.getAll("redirect_url");
  const target = AUTH_PAGE_PATH.test(url.pathname)
    ? redirects.length === 1 ? redirects[0] : null
    : rawUrl.replace(/^https?:\/\/[^/?#]+/i, "");
  if (!target || target.length > 2048 || /[#\s\\]/.test(target)) return null;

  const confirmation = routineActionReturnTarget(target);
  if (confirmation) return confirmation;
  const queryStart = target.indexOf("?");
  if (queryStart < 0 || !ROUTINE_SOURCE_CHAT_PATH.test(target.slice(0, queryStart))) return null;
  const params = new URLSearchParams(target.slice(queryStart + 1));
  const chats = params.getAll("sourceChat");
  const launches = params.getAll("launch");
  if ([...params.keys()].some(key => key !== "sourceChat" && key !== "launch" && key !== "runtime")
    || chats.length !== 1 || !CanonicalChatIdSchema.safeParse(chats[0]).success
    || launches.length !== 1 || launches[0] !== "__chat__" || !hasValidRoutineRuntime(params)) return null;
  return target;
}

export function buildPostAuthRedirectPath(rawUrl: string): string {
  try {
    const url = new URL(rawUrl, 'https://app.matrix-os.com');
    const normalizedPath = url.pathname.replace(/^\/{2,}/, '/');
    const postHogConsent = postHogRestSignInReturn('GET', rawUrl);
    if (postHogConsent) return postHogConsent;
    // URL parsing strips raw tabs and newlines, which could turn a malformed consent state into a valid one.
    const canPreserveState = !/[\x00-\x1f\x7f]/.test(rawUrl);
    const workspaceConsent = canPreserveState && matrixOAuthSignInReturn('GET', url.href);
    if (workspaceConsent) return workspaceConsent;
    const routineChat = routineChatAuthReturnPath(rawUrl);
    if (routineChat) return routineChat;
    if (ROUTINE_CONFIRMATION_PATH.test(url.pathname)) return '/';
    const directSlackLink = slackLinkReturnTarget(url.pathname + url.search);
    if (directSlackLink && !url.hash) return directSlackLink;
    const authPage = AUTH_PAGE_PATH.test(normalizedPath);
    if (authPage && url.searchParams.getAll("redirect_url").length === 1) {
      const target = url.searchParams.get("redirect_url");
      const linked = slackLinkReturnTarget(target);
      if (linked) return linked;
      if (target?.startsWith('/') && !target.startsWith('//')) {
        const postHogReturn = postHogRestSignInReturn('GET', target);
        if (postHogReturn) return postHogReturn;
      }
    }
    const path = authPage ? '/' : normalizedPath;
    const params = new URLSearchParams();
    const runtime = url.searchParams.get('runtime');
    if (runtime && RuntimeSlotSchema.safeParse(runtime).success) {
      params.set('runtime', runtime);
    }
    const deviceReturn = normalizeDeviceReturnPath(url.searchParams.get('device_return'));
    if (deviceReturn) params.set('device_return', deviceReturn);
    // A Chat reference is navigation only; authorization is checked when it opens.
    // Messaging handoffs always return to the owner's primary computer.
    const chats = url.searchParams.getAll('chat');
    const chat = CanonicalChatIdSchema.safeParse(chats.length === 1 ? chats[0] : null);
    if (path === '/' && chat.success) {
      params.set('chat', chat.data);
      params.set('launch', '__chat__');
      params.set('runtime', 'primary');
    }
    // Consent survives browser sign-in only on its exact launcher route.
    const states = url.searchParams.getAll('state');
    if (path === '/auth/gmail' && canPreserveState
      && states.length === 1 && /^[A-Za-z0-9_-]{43}$/.test(states[0])) {
      params.set('state', states[0]);
    }
    const query = params.toString();
    return query ? `${path}?${query}` : path;
  } catch (err: unknown) {
    console.warn('[platform] Failed to build post-auth redirect:', err instanceof Error ? err.message : String(err));
    return '/';
  }
}

export function normalizePostAuthRedirectPath(value: string | undefined): string {
  if (!value) return '/';
  try {
    const url = new URL(value, 'https://app.matrix-os.com');
    if (url.origin !== 'https://app.matrix-os.com') return '/';
    return buildPostAuthRedirectPath(value);
  } catch (err: unknown) {
    console.warn('[platform] Failed to normalize app-session redirect:', err instanceof Error ? err.message : String(err));
    return '/';
  }
}

export function isAppDomainGatewayPath(path: string): boolean {
  return (
    path.startsWith('/api/') ||
    path.startsWith('/ws') ||
    path.startsWith('/files/') ||
    path.startsWith('/icons/') ||
    path.startsWith('/modules/') ||
    path === '/health'
  );
}

function isRuntimeDataPath(path: string): boolean {
  return (
    isAppDomainGatewayPath(path) ||
    path === '/apps' ||
    path.startsWith('/apps/')
  );
}

function isAuthShellPagePath(path: string): boolean {
  return !isRuntimeDataPath(path) &&
    !path.startsWith('/vps') &&
    !path.startsWith('/internal/') &&
    !path.startsWith('/billing/') &&
    path !== '/metrics';
}

export function shouldProxyShellForBillingGate(input: {
  isAppDomain: boolean;
  method: string;
  upstreamPath: string;
}): boolean {
  return (
    input.isAppDomain &&
    (input.method === 'GET' || input.method === 'HEAD') &&
    !isRuntimeDataPath(input.upstreamPath)
  );
}

export function shouldProxyAuthShellForUnroutedUser(input: {
  isAppDomain: boolean;
  method: string;
  path: string;
}): boolean {
  return (
    input.isAppDomain &&
    (input.method === 'GET' || input.method === 'HEAD'
      // Clerk's Next cache invalidation is a POST Server Action on auth pages.
      || (input.method === 'POST' && (
        input.path === '/slack/install' ||
        input.path === '/slack/oauth/complete' ||
        input.path === '/sign-in' || input.path.startsWith('/sign-in/')
        || input.path === '/sign-up' || input.path.startsWith('/sign-up/')
      ))) &&
    isAuthShellPagePath(input.path)
  );
}

/** Next sends its build's deployment ID on actions. The auth shell still authenticates the request. */
export function isPlatformShellServerAction(input: {
  method: string;
  path: string;
  actionId?: string;
  deploymentId?: string;
}): boolean {
  const { path } = input;
  return input.method === 'POST'
    && Boolean(input.actionId)
    && input.deploymentId?.startsWith(PLATFORM_SHELL_DEPLOYMENT_PREFIX) === true
    && isAuthShellPagePath(path)
    && !/^\/(?:vm|gateway|api|files|icons|modules)(?:\/|$)/.test(path);
}

export function buildBillingSetupPath(rawUrl: string, runtimeSlot?: string): string {
  try {
    const url = new URL(rawUrl, 'https://app.matrix-os.com');
    const deviceReturn = url.searchParams.get('device_return');
    const parsedRuntimeSlot = RuntimeSlotSchema.safeParse(
      runtimeSlot ?? url.searchParams.get('runtime'),
    );
    const target = new URL('/', url.origin);
    target.searchParams.set('billing', 'setup');
    if (deviceReturn) target.searchParams.set('device_return', deviceReturn);
    if (parsedRuntimeSlot.success && parsedRuntimeSlot.data !== 'primary') {
      target.searchParams.set('runtime', parsedRuntimeSlot.data);
    }
    return `${target.pathname}${target.search}`;
  } catch (err: unknown) {
    console.warn('[platform] Failed to build billing setup URL:', err instanceof Error ? err.message : String(err));
    return '/?billing=setup';
  }
}

export function isBillingSetupPath(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl, 'https://app.matrix-os.com');
    return url.pathname === '/' && url.searchParams.get('billing') === 'setup';
  } catch (err: unknown) {
    console.warn('[platform] Failed to parse billing setup URL:', err instanceof Error ? err.message : String(err));
    return false;
  }
}

export function isSignupBillingHandoff(rawUrl: string): boolean {
  if (rawUrl.length > MAX_SIGNUP_BILLING_HANDOFF_URL_LENGTH) return false;

  try {
    const url = new URL(rawUrl, 'https://app.matrix-os.com');
    const billingValues = url.searchParams.getAll('billing');
    const handoffValues = url.searchParams.getAll('handoff');
    return (
      url.pathname === '/' &&
      billingValues.length === 1 &&
      billingValues[0] === 'setup' &&
      handoffValues.length === 1 &&
      handoffValues[0] === 'signup'
    );
  } catch (err: unknown) {
    console.warn(
      '[platform] Failed to parse signup billing handoff URL:',
      err instanceof Error ? err.name : typeof err,
    );
    return false;
  }
}

export function getAuthShellOrigin(env: NodeJS.ProcessEnv): string {
  const host = env.AUTH_SHELL_HOST?.trim() || '127.0.0.1';
  const port = env.AUTH_SHELL_PORT?.trim() || '3200';
  return `http://${host}:${port}`;
}
