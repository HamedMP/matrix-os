import { MISSION_WORKER_SOURCE_HEADER, MISSION_WORKER_HEADER } from "@matrix-os/contracts/mission-worker-grant";
import { PLACEMENT_TICKET_HEADER } from '@matrix-os/contracts/mission-placements';
import { createHmac } from 'node:crypto';
import { z } from 'zod/v4';
import { GMAIL_HOSTED_GRANT_PROOF_HEADER, GMAIL_HOSTED_REVOCATION_PROOF_HEADER } from '@matrix-os/contracts';
import {
  NATIVE_APP_SESSION_PROXY_HEADER,
  PLATFORM_SESSION_PROXY_HEADER,
} from './session-cookies.js';
import { RuntimeSlotSchema } from './customer-vps-schema.js';
import { timingSafeTokenEquals } from './platform-token.js';
import type { AppDomainIdentity } from './session-routing-identity.js';
import { RABBIT_TEMPLATE_SESSION_HEADER } from '@matrix-os/contracts/rabbits';

export const EDGE_SECRET_HEADER = 'x-matrix-edge-secret';
export const APP_ASSET_ROUTE_TOKEN_PARAM = 'matrix_asset_token';
export const APP_ASSET_ROUTE_OMITTED_QUERY_PARAMS = [APP_ASSET_ROUTE_TOKEN_PARAM] as const;
const VERIFIED_HUMAN_DEVICE_PROXY_HEADER = 'x-matrix-verified-human-device';

const SENSITIVE_PROXY_HEADERS = new Set([
  RABBIT_TEMPLATE_SESSION_HEADER,
  PLACEMENT_TICKET_HEADER,
  MISSION_WORKER_SOURCE_HEADER,
  MISSION_WORKER_HEADER,
  'authorization',
  'x-platform-user-id',
  'x-platform-verified',
  'x-platform-preview-terminal',
  'cookie',
  EDGE_SECRET_HEADER,
  NATIVE_APP_SESSION_PROXY_HEADER,
  VERIFIED_HUMAN_DEVICE_PROXY_HEADER,
  PLATFORM_SESSION_PROXY_HEADER,
  'x-matrix-code-proxy-token',
  'x-matrix-custom-mcp-approval-proof',
  'x-matrix-browser-approval-proof',
  'x-matrix-routine-action-proof',
  'x-matrix-routine-origin-proof',
  'x-matrix-routine-creation-proof',
  'x-matrix-routine-full-access-proof',
  'x-matrix-preview-drive-turn-proof',
  'x-matrix-google-owner-authorization',
  GMAIL_HOSTED_REVOCATION_PROOF_HEADER,
  GMAIL_HOSTED_GRANT_PROOF_HEADER,
  // Spec 2707: owned-machine origin credentials are platform-only.
  'cf-access-client-id',
  'cf-access-client-secret',
]);

export function applyCookieRoutedShellAssetCacheHeaders(headers: Headers): void {
  headers.set('cache-control', 'private, no-store');
  headers.set('cdn-cache-control', 'no-store');
  headers.set('cloudflare-cdn-cache-control', 'no-store');
  addVaryHeader(headers, ['Cookie', 'Accept-Encoding']);
}

export function applyAppDomainRuntimeAssetCacheHeaders(
  headers: Headers,
  path: string,
  rawUrl: string,
  status: number,
  upstreamCacheControl: string | null = null,
): void {
  const policy = getAppDomainRuntimeAssetCachePolicy(headers, path, rawUrl);
  if (policy === null) return;
  // Only real asset bytes are content-addressed. A 404/5xx for a hashed chunk
  // (runtime restarting, waking, or mid-update) cached as `immutable` survives
  // every reload and turns one transient miss into a permanent ChunkLoadError.
  // A 304 revalidates bytes the browser already holds, so it keeps the policy.
  if (status !== 304 && (status < 200 || status >= 300)) {
    applyCookieRoutedShellAssetCacheHeaders(headers);
    return;
  }
  // The gateway marks app documents and retired service workers below assets/
  // as no-store: their security headers depend on the request.
  if (isViteAppAssetPath(path) && /(?:^|[,\s])no-store(?:$|[,\s])/i.test(upstreamCacheControl ?? '')) {
    applyCookieRoutedShellAssetCacheHeaders(headers);
    return;
  }
  const immutable = policy.maxAge === ONE_YEAR_SECONDS ? ', immutable' : '';
  headers.set('cache-control', `private, max-age=${policy.maxAge}${immutable}`);
  headers.set('cdn-cache-control', 'no-store');
  headers.set('cloudflare-cdn-cache-control', 'no-store');
  if (policy.varyOnCookie) {
    addVaryHeader(headers, ['Cookie', 'Accept-Encoding']);
    return;
  }
  // Content-addressed icon bytes (`?v=` matched the served ETag) are the same
  // for every session that can emit that URL, so the browser may keep them
  // across Clerk session-cookie rotations. Varying on Cookie here made every
  // launcher icon re-download on each shell open for customer VPS users.
  removeVaryHeaderValue(headers, 'Cookie');
  addVaryHeader(headers, ['Accept-Encoding']);
}

const ONE_YEAR_SECONDS = 31_536_000;
const ONE_DAY_SECONDS = 86_400;

interface AppDomainRuntimeAssetCachePolicy {
  maxAge: number;
  varyOnCookie: boolean;
}

function getAppDomainRuntimeAssetCachePolicy(
  headers: Headers,
  path: string,
  rawUrl: string,
): AppDomainRuntimeAssetCachePolicy | null {
  if (path.startsWith('/_next/static/') || isViteAppAssetPath(path)) {
    return { maxAge: ONE_YEAR_SECONDS, varyOnCookie: true };
  }
  if (path.startsWith('/icons/')) {
    try {
      const requestedVersion = new URL(rawUrl, 'https://app.matrix-os.com').searchParams.get('v');
      const responseVersion = headers.get('etag')?.replace(/^W\//, '').replace(/^"|"$/g, '');
      return requestedVersion && requestedVersion === responseVersion
        ? { maxAge: ONE_YEAR_SECONDS, varyOnCookie: false }
        : { maxAge: ONE_DAY_SECONDS, varyOnCookie: true };
    } catch (err: unknown) {
      console.warn('[platform] Failed to parse runtime asset cache URL:', err instanceof Error ? err.message : String(err));
      return { maxAge: ONE_DAY_SECONDS, varyOnCookie: true };
    }
  }
  if (path.startsWith('/fonts/') || path.startsWith('/wallpapers/')) {
    return { maxAge: ONE_DAY_SECONDS, varyOnCookie: true };
  }
  return null;
}

function removeVaryHeaderValue(headers: Headers, value: string): void {
  const vary = headers.get('vary');
  if (!vary) return;
  const remaining = vary
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part && part.toLowerCase() !== value.toLowerCase());
  if (remaining.length === 0) {
    headers.delete('vary');
  } else {
    headers.set('vary', remaining.join(', '));
  }
}

function addVaryHeader(headers: Headers, values: string[]): void {
  const vary = headers.get('vary');
  const varyParts = new Set(
    (vary ?? '')
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean),
  );
  for (const value of values) {
    varyParts.add(value);
  }
  headers.set('vary', Array.from(varyParts).join(', '));
}

export function applySandboxedAppAssetCorsHeaders(headers: Headers, path: string, origin: string | undefined): void {
  if (!isViteAppAssetPath(path) || origin !== 'null') return;
  // Runtime apps execute from a sandboxed srcdoc iframe with an opaque null
  // origin. Asset requests use explicit /vm/{handle}/apps/... URLs so they do
  // not need relaxed SameSite cookies to cross that sandbox boundary.
  headers.set('access-control-allow-origin', 'null');
  headers.set('access-control-allow-credentials', 'true');
  addVaryHeader(headers, ['Origin']);
}

export function isCodeDomainStaticAssetPath(path: string): boolean {
  return (
    path === '/favicon.ico' ||
    path.startsWith('/_static/') ||
    /^\/stable-[^/]+\/static\//.test(path)
  );
}

export function isAppDomainStaticAssetPath(path: string): boolean {
  return (
    path === '/favicon.ico' ||
    path === '/icon.png' ||
    path === '/manifest.json' ||
    path === '/og.png' ||
    path.startsWith('/_next/static/') ||
    path.startsWith('/_next/image') ||
    path.startsWith('/fonts/') ||
    path.startsWith('/wallpapers/') ||
    isViteAppAssetPath(path)
  );
}

export function isViteAppAssetPath(path: string): boolean {
  return /^\/apps\/[a-z0-9][a-z0-9-]{0,63}\/assets\/.+/.test(path);
}

export function getViteAppAssetSlug(path: string): string | null {
  const match = path.match(/^\/apps\/([a-z0-9][a-z0-9-]{0,63})\/assets\/.+/);
  return match?.[1] ?? null;
}

export function hasValidExplicitVmAppAssetToken(input: {
  method: string;
  rawUrl: string;
  route: { handle: string; upstreamPath: string };
  platformSecret: string;
}): boolean {
  if (input.method !== 'GET' && input.method !== 'HEAD') return false;
  const slug = getViteAppAssetSlug(input.route.upstreamPath);
  if (!slug) return false;
  try {
    const url = new URL(input.rawUrl, 'https://app.matrix-os.com');
    const runtimeParam = url.searchParams.get('runtime');
    if (runtimeParam !== null && !RuntimeSlotSchema.safeParse(runtimeParam).success) {
      return false;
    }
    return verifyAppAssetRouteToken({
      token: url.searchParams.get(APP_ASSET_ROUTE_TOKEN_PARAM),
      expectedHandle: input.route.handle,
      expectedSlug: slug,
      expectedRuntimeSlot: runtimeParam ?? 'primary',
      platformSecret: input.platformSecret,
    });
  } catch (err: unknown) {
    console.warn('[platform] Failed to parse explicit VM asset URL:', err instanceof Error ? err.message : String(err));
    return false;
  }
}

function getViteAppHtmlSlug(path: string): string | null {
  const match = path.match(/^\/apps\/([a-z0-9][a-z0-9-]{0,63})(?:\/(?:index\.html)?)?$/);
  return match?.[1] ?? null;
}

const AppAssetRouteTokenPayloadSchema = z.object({
  v: z.literal(1),
  handle: z.string().min(1).max(64),
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  runtimeSlot: RuntimeSlotSchema.optional(),
}).strict();

type AppAssetRouteTokenPayload = z.infer<typeof AppAssetRouteTokenPayloadSchema>;

function signAppAssetRouteToken(
  payload: AppAssetRouteTokenPayload,
  platformSecret: string,
): string {
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', platformSecret)
    .update(encodedPayload)
    .digest('base64url');
  return `${encodedPayload}.${signature}`;
}

function buildAppAssetRouteToken(
  handle: string,
  slug: string,
  runtimeSlot: string,
  platformSecret: string,
): string {
  // Vite can lazy-load chunks long after initial HTML render, and browser
  // module imports cannot refresh query tokens without a full page reload. The
  // token therefore gates static app bundle assets by handle+slug, not time.
  return signAppAssetRouteToken({
    v: 1,
    handle,
    slug,
    runtimeSlot,
  }, platformSecret);
}

export function verifyAppAssetRouteToken(input: {
  token: string | null;
  expectedHandle: string;
  expectedSlug: string;
  expectedRuntimeSlot: string;
  platformSecret: string;
}): boolean {
  if (!input.token || !input.platformSecret) return false;
  const [encodedPayload, signature, extra] = input.token.split('.');
  if (!encodedPayload || !signature || extra !== undefined) return false;
  const expectedSignature = createHmac('sha256', input.platformSecret)
    .update(encodedPayload)
    .digest('base64url');
  if (!timingSafeTokenEquals(signature, expectedSignature)) return false;

  try {
    const parsed = AppAssetRouteTokenPayloadSchema.safeParse(
      JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')),
    );
    if (!parsed.success) return false;
    return (
      parsed.data.handle === input.expectedHandle &&
      parsed.data.slug === input.expectedSlug &&
      (
        parsed.data.runtimeSlot === input.expectedRuntimeSlot ||
        (parsed.data.runtimeSlot === undefined && input.expectedRuntimeSlot === 'primary')
      )
    );
  } catch (err: unknown) {
    console.warn('[platform] Failed to parse app asset route token:', err instanceof Error ? err.message : String(err));
    return false;
  }
}

export function appendQueryParamToPath(path: string, key: string, value: string): string {
  const hashStart = path.indexOf('#');
  const pathAndQuery = hashStart === -1 ? path : path.slice(0, hashStart);
  const hash = hashStart === -1 ? '' : path.slice(hashStart);
  const separator = pathAndQuery.includes('?') ? '&' : '?';
  return `${pathAndQuery}${separator}${encodeURIComponent(key)}=${encodeURIComponent(value)}${hash}`;
}

export function readAppAssetRouteToken(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl, 'https://app.matrix-os.com');
    return url.searchParams.get(APP_ASSET_ROUTE_TOKEN_PARAM);
  } catch (err: unknown) {
    console.warn('[platform] Failed to read app asset route token:', err instanceof Error ? err.message : String(err));
    return null;
  }
}

function addAppAssetRouteParams(path: string, runtimeSlot: string, assetToken: string): string {
  const hashStart = path.indexOf('#');
  const pathAndQuery = hashStart === -1 ? path : path.slice(0, hashStart);
  const hash = hashStart === -1 ? '' : path.slice(hashStart);
  const queryStart = pathAndQuery.indexOf('?');
  const pathname = queryStart === -1 ? pathAndQuery : pathAndQuery.slice(0, queryStart);
  const params = new URLSearchParams(queryStart === -1 ? '' : pathAndQuery.slice(queryStart + 1));
  params.delete('runtime');
  if (runtimeSlot !== 'primary') {
    params.set('runtime', runtimeSlot);
  }
  params.set(APP_ASSET_ROUTE_TOKEN_PARAM, assetToken);
  return `${pathname}?${params.toString()}${hash}`;
}

function rewriteSandboxedViteAppAssetUrls(
  html: string,
  handle: string,
  path: string,
  runtimeSlot: string,
  platformSecret: string,
): string {
  const slug = getViteAppHtmlSlug(path);
  if (!slug || !platformSecret) return html;
  const assetToken = buildAppAssetRouteToken(handle, slug, runtimeSlot, platformSecret);
  const appAssetPrefix = `/apps/${slug}/assets/`;
  const rewriteTag = (tag: string): string => tag.replace(
    /\b(src|href)=(["'])([^"']+)\2/g,
    (match: string, attr: string, quote: string, value: string) => {
      const assetRemainder = value.startsWith('./assets/')
        ? value.slice('./assets/'.length)
        : value.startsWith(appAssetPrefix)
          ? value.slice(appAssetPrefix.length)
          : null;
      if (!assetRemainder) return match;
      const explicitAssetPath = addAppAssetRouteParams(
        `/vm/${handle}/apps/${slug}/assets/${assetRemainder}`,
        runtimeSlot,
        assetToken,
      );
      return `${attr}=${quote}${explicitAssetPath}${quote}`;
    },
  );

  let rewritten = '';
  let cursor = 0;
  while (cursor < html.length) {
    const tagStart = html.indexOf('<', cursor);
    if (tagStart === -1) {
      rewritten += html.slice(cursor);
      break;
    }
    const tagEnd = html.indexOf('>', tagStart + 1);
    if (tagEnd === -1) {
      rewritten += html.slice(cursor);
      break;
    }
    rewritten += html.slice(cursor, tagStart);
    const tag = html.slice(tagStart, tagEnd + 1);
    const tagName = tag.match(/^<\s*([a-zA-Z][a-zA-Z0-9-]*)\b/)?.[1]?.toLowerCase();
    const shouldRewriteTag = tagName === 'script' || tagName === 'link';
    rewritten += shouldRewriteTag ? rewriteTag(tag) : tag;
    cursor = tagEnd + 1;

    if (tagName === 'script' && !/\/\s*>$/.test(tag)) {
      const scriptCloseStart = html.toLowerCase().indexOf('</script', cursor);
      if (scriptCloseStart === -1) continue;
      const scriptCloseEnd = html.indexOf('>', scriptCloseStart + '</script'.length);
      if (scriptCloseEnd === -1) continue;
      rewritten += html.slice(cursor, scriptCloseEnd + 1);
      cursor = scriptCloseEnd + 1;
    }
  }
  return rewritten;
}

function rewriteSandboxedViteJsAssetImports(
  js: string,
  runtimeSlot: string,
  assetToken: string | null,
): string {
  if (!assetToken) return js;
  return js.replace(
    /((?:\bimport\s*\(\s*)|(?:\bimport\s*)|(?:\b(?:import|export)[^"']*?\bfrom\s*))(["'])(\.\/[^"']+\.(?:js|css)(?:\?[^"'#]*)?(?:#[^"']*)?)\2/g,
    (_match: string, prefix: string, quote: string, value: string) => {
      return `${prefix}${quote}${addAppAssetRouteParams(value, runtimeSlot, assetToken)}${quote}`;
    },
  );
}

function rewriteSandboxedViteCssAssetUrls(
  css: string,
  runtimeSlot: string,
  assetToken: string | null,
): string {
  if (!assetToken) return css;
  const withImports = css.replace(
    /(@import\s+)(["'])(\.\/[^"']+)\2/gi,
    (_match: string, prefix: string, quote: string, value: string) => {
      return `${prefix}${quote}${addAppAssetRouteParams(value, runtimeSlot, assetToken)}${quote}`;
    },
  );
  return withImports.replace(
    /\burl\(\s*(?:(["'])(\.\/[^"']+)\1|(\.\/[^)\s]+))\s*\)/gi,
    (_match: string, quote: string | undefined, quotedValue: string | undefined, unquotedValue: string | undefined) => {
      const value = quotedValue ?? unquotedValue;
      if (!value) return _match;
      const rewritten = addAppAssetRouteParams(value, runtimeSlot, assetToken);
      return `url(${quote ?? ''}${rewritten}${quote ?? ''})`;
    },
  );
}

export async function buildAppDomainProxyResponse(input: {
  upstream: Response;
  responseHeaders: Headers;
  path: string;
  handle: string;
  runtimeSlot: string;
  platformSecret: string;
  assetRouteToken?: string | null;
}): Promise<Response> {
  // General fetch sanitization removes decoded wire lengths. Identity-encoded
  // attachment streams are not rewritten, so retain their exact length for
  // native integrity checks, browser progress, and validated range resumption.
  if (input.path === '/api/files/media'
    && /^attachment(?:;|$)/i.test(input.upstream.headers.get('content-disposition') ?? '')
    && !input.upstream.headers.get('content-encoding')) {
    const length = input.upstream.headers.get('content-length');
    if (length !== null && /^\d+$/.test(length) && Number.isSafeInteger(Number(length))) {
      input.responseHeaders.set('content-length', length);
      input.responseHeaders.set('cache-control', 'private, no-store, no-transform');
    }
  }
  if (getViteAppHtmlSlug(input.path) && input.responseHeaders.get('content-type')?.includes('text/html')) {
    const html = await input.upstream.text();
    input.responseHeaders.delete('content-length');
    return new Response(rewriteSandboxedViteAppAssetUrls(
      html,
      input.handle,
      input.path,
      input.runtimeSlot,
      input.platformSecret,
    ), {
      status: input.upstream.status,
      headers: input.responseHeaders,
    });
  }
  if (
    getViteAppAssetSlug(input.path) &&
    input.assetRouteToken &&
    input.responseHeaders.get('content-type')?.includes('javascript')
  ) {
    const js = await input.upstream.text();
    input.responseHeaders.delete('content-length');
    return new Response(rewriteSandboxedViteJsAssetImports(js, input.runtimeSlot, input.assetRouteToken), {
      status: input.upstream.status,
      headers: input.responseHeaders,
    });
  }
  if (
    getViteAppAssetSlug(input.path) &&
    input.assetRouteToken &&
    input.responseHeaders.get('content-type')?.includes('text/css')
  ) {
    const css = await input.upstream.text();
    input.responseHeaders.delete('content-length');
    return new Response(rewriteSandboxedViteCssAssetUrls(css, input.runtimeSlot, input.assetRouteToken), {
      status: input.upstream.status,
      headers: input.responseHeaders,
    });
  }
  return new Response(input.upstream.body, {
    status: input.upstream.status,
    headers: input.responseHeaders,
  });
}

export function buildCodeDomainProxyHeaders(
  requestHeaders: Record<string, string | undefined>,
  host: string,
  codeProxyToken?: string,
): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(requestHeaders)) {
    if (shouldForwardProxyHeader(key, value)) {
      headers.set(key, value);
    }
  }
  if (codeProxyToken) {
    headers.set('x-matrix-code-proxy-token', codeProxyToken);
  }
  headers.set('host', host);
  headers.set('x-forwarded-host', host);
  headers.set('x-forwarded-proto', 'https');
  headers.set('connection', 'close');
  return headers;
}

// RFC 9110 section 7.6.1 hop-by-hop headers. Forwarding a client's
// `Connection: close` would make the customer VPS close the pooled upstream
// socket. WebSocket upgrades use the dedicated ws-upgrade path, not fetch.
const HOP_BY_HOP_PROXY_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'upgrade',
  'te',
  'trailer',
]);

/** Copies forwardable request headers, dropping hop-by-hop and `Connection`-nominated headers. */
export function buildForwardedProxyHeaders(requestHeaders: Record<string, string | undefined>): Headers {
  const nominated = new Set<string>();
  for (const [key, value] of Object.entries(requestHeaders)) {
    if (key.toLowerCase() !== 'connection' || !value) continue;
    for (const token of value.split(',')) {
      const name = token.trim().toLowerCase();
      if (name) nominated.add(name);
    }
  }
  const headers = new Headers();
  for (const [key, value] of Object.entries(requestHeaders)) {
    const lowerKey = key.toLowerCase();
    if (HOP_BY_HOP_PROXY_HEADERS.has(lowerKey) || nominated.has(lowerKey)) continue;
    if (shouldForwardProxyHeader(key, value)) headers.set(key, value);
  }
  return headers;
}

export function shouldForwardProxyHeader(key: string, value: string | undefined): value is string {
  const lowerKey = key.toLowerCase();
  return lowerKey !== 'host' && !SENSITIVE_PROXY_HEADERS.has(lowerKey) && Boolean(value);
}

export function setVerifiedHumanDeviceProxyHeader(
  headers: Headers,
  identity: AppDomainIdentity,
  runtimeToken: string | undefined,
): void {
  const device = identity.verifiedHumanDevice;
  if (!runtimeToken || !identity.userId || identity.source !== 'auth'
    || identity.sessionProvenance !== 'clerk-device' || !device
    || device.expiresAt <= Math.floor(Date.now() / 1000)) return;

  const { client, expiresAt } = device;
  const digest = createHmac('sha256', runtimeToken)
    .update(`matrix-human-device:v1\0${identity.userId}\0${client}\0${expiresAt}`)
    .digest('hex');
  headers.set(VERIFIED_HUMAN_DEVICE_PROXY_HEADER, `${client}.${expiresAt}.${digest}`);
}
