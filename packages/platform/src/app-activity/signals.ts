import { createHash } from 'node:crypto';
import { z } from 'zod/v4';

export const DIRECT_REFERRER = 'Direct';
export const OTHER_REFERRER = 'Other';
/** Matrix.page is served only from this origin (see packages/edge-router/src/sites.ts). */
const MATRIX_PAGE_HOST = 'matrix.page';
const MAX_HOST_LENGTH = 253;
const MAX_REFERRER_INPUT = 2_048;
// Same shape as CollaborationRuntimeIdSchema, so every accepted directory event has a valid ref.
const RuntimeIdSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/);
const AppSlugSchema = z.string().min(1).max(256).regex(/^[A-Za-z0-9_-]+$/);

/**
 * The owner's app as seen by every share surface: the runtime that hosts it
 * and the app slug in that runtime's home. Organization shares carry it as
 * `collaboration_directory.runtime_id` + `app_id`; Matrix.page carries it as
 * `public_sites.machine_id` + `app_slug`. Both name the same `vps:<machine>`.
 */
export function appShareRef(runtimeId: string, appSlug: string): string {
  return `${RuntimeIdSchema.parse(runtimeId)}/${AppSlugSchema.parse(appSlug)}`;
}

export function siteAppShareRef(machineId: string, appSlug: string): string {
  return appShareRef(`vps:${machineId}`, appSlug);
}

/** Activity days are UTC calendar dates. */
export function activityDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/**
 * Host only: paths, queries, fragments, ports and non-http(s) schemes are
 * dropped. Missing, unparsable and same-site referrers count as Direct.
 */
export function normalizeReferrerHost(raw: string | undefined, siteHost = MATRIX_PAGE_HOST): string {
  const value = raw?.trim();
  if (!value || value.length > MAX_REFERRER_INPUT) return DIRECT_REFERRER;
  let url: URL;
  try {
    url = new URL(value);
  } catch (error: unknown) {
    if (error instanceof TypeError) return DIRECT_REFERRER;
    throw error;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return DIRECT_REFERRER;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || host === siteHost || host.endsWith(`.${siteHost}`)) return DIRECT_REFERRER;
  return host.slice(0, MAX_HOST_LENGTH);
}

/**
 * Known crawlers, link previewers and HTTP libraries. A missing agent is not
 * treated as a bot: older edge deployments do not forward it.
 */
const KNOWN_BOT_AGENTS = new RegExp([
  'bot\\b', 'bot/', 'crawler', 'spider', 'slurp', 'facebookexternalhit', 'embedly', 'whatsapp',
  'slackbot', 'telegrambot', 'discordbot', 'twitterbot', 'linkedinbot', 'pinterest', 'skypeuripreview',
  'bingpreview', 'headlesschrome', 'lighthouse', 'pagespeed', 'curl/', 'wget/', 'python-requests',
  'python-urllib', 'aiohttp', 'go-http-client', 'okhttp', 'axios/', 'node-fetch', 'undici', 'java/',
  'libwww', 'httpclient', 'scrapy', 'phantomjs',
].join('|'), 'i');

export function isKnownBotUserAgent(userAgent: string | undefined): boolean {
  return Boolean(userAgent && KNOWN_BOT_AGENTS.test(userAgent.slice(0, 512)));
}

/** SHA-256 of the day's salt and length-delimited visitor fields; only this hash is stored. */
export function visitorHash(salt: Buffer, siteId: string, clientIp: string, userAgent: string): string {
  const hash = createHash('sha256').update(salt);
  for (const field of [siteId, clientIp.slice(0, 128), userAgent.slice(0, 512)]) {
    const bytes = Buffer.from(field, 'utf8');
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.byteLength);
    hash.update(length).update(bytes);
  }
  return hash.digest('hex');
}
