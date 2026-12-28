import { platformClerkPartyChecksTotal } from './metrics.js';
import { apiOrigin, appOrigin } from './origins.js';
import { MATRIX_PAGE_CLERK_DOMAIN } from './sites/email-auth-page.js';
import { logEvent, type LogFields, type LogSeverity } from './structured-log.js';

/**
 * The pages whose Clerk sign-ins this platform takes. Clerk writes the Origin of
 * the asking browser into a session token as `azp` ("authorized party").
 *
 * `watch` accepts every verified sign-in and reports the pages that are not on
 * the list; `enforce` refuses those. Both steps come from one env setting, not a
 * PostHog flag: a flag that is unknown or unreachable would quietly go back to
 * accepting everything.
 *
 * A sign-in without `azp` is accepted in both steps. Clerk leaves it out when a
 * request has no Origin header: always for the phone app and for sign-ins made
 * through Clerk's server API (our PR checks), and sometimes for browser cookies.
 * That is why the check is here and not Clerk's own `authorizedParties`, which
 * refuses such tokens in newer @clerk/backend releases (clerk/javascript#9249).
 */
export type ClerkPartiesMode = 'watch' | 'enforce';

export interface ClerkPartiesConfig {
  mode: ClerkPartiesMode;
  parties: readonly string[];
  /** How many configured entries could not be used. Always 0 while enforcing. */
  unusable: number;
}

/** Shared-app viewers sign in here. Only the Sites routes take these sign-ins. */
export const MATRIX_PAGE_ORIGIN = `https://${MATRIX_PAGE_CLERK_DOMAIN}`;

const MODE_SETTING = 'CLERK_AUTHORIZED_PARTIES_MODE';
const LIST_SETTING = 'CLERK_AUTHORIZED_PARTIES';
const MAX_EXTRA_PARTIES = 32;
const MAX_ORIGIN_LENGTH = 200;
const MAX_REPORTED_ORIGINS = 50;
const REPORT_INTERVAL_MS = 60_000;

/** Names the setting only, never its value. */
export class ClerkPartiesConfigurationError extends Error {
  constructor(setting: string) {
    super(`Invalid Clerk sign-in page setting: ${setting}`);
    this.name = 'ClerkPartiesConfigurationError';
  }
}

/** Exactly what a browser sends as Origin: https (http on this computer only), no path, port 443 left out. */
function isPageOrigin(value: string): boolean {
  if (value.length > MAX_ORIGIN_LENGTH || value.includes('*') || !URL.canParse(value)) return false;
  const url = new URL(value);
  const local = url.hostname === 'localhost' || url.hostname.endsWith('.localhost') || url.hostname === '127.0.0.1';
  return url.origin === value && (url.protocol === 'https:' || (url.protocol === 'http:' && local));
}

function splitList(value: string | undefined): string[] {
  return value?.trim() ? value.split(',').map((entry) => entry.trim()) : [];
}

/** The addresses this platform serves its own sign-in pages on, so a deployment cannot forget them. */
function ownPages(env: NodeJS.ProcessEnv): string[] {
  const hosts = [...splitList(env.MATRIX_APP_DOMAIN_HOSTS), ...splitList(env.MATRIX_CODE_DOMAIN_HOSTS)]
    .filter((host) => host !== '' && !/(?:^|\.)localhost$/.test(host));
  return [appOrigin(env), apiOrigin(env), ...hosts.map((host) => `https://${host.toLowerCase()}`)];
}

export function loadClerkPartiesConfig(env: NodeJS.ProcessEnv): ClerkPartiesConfig {
  const mode = env[MODE_SETTING]?.trim() || 'watch';
  if (mode !== 'watch' && mode !== 'enforce') throw new ClerkPartiesConfigurationError(MODE_SETTING);
  const extra = splitList(env[LIST_SETTING]);
  // A list that is too long is a mistake as a whole; take none of it.
  const usableExtra = extra.length > MAX_EXTRA_PARTIES ? [] : extra.filter(isPageOrigin);
  const own = ownPages(env);
  const usableOwn = own.filter(isPageOrigin);
  if (mode === 'enforce') {
    if (usableOwn.length !== own.length) throw new ClerkPartiesConfigurationError('platform page origins');
    if (usableExtra.length !== extra.length) throw new ClerkPartiesConfigurationError(LIST_SETTING);
  }
  return {
    mode,
    parties: [...new Set([...usableOwn, ...usableExtra])],
    unusable: own.length - usableOwn.length + extra.length - usableExtra.length,
  };
}

export type ClerkPartyOutcome = 'listed' | 'absent' | 'unlisted';

export interface ClerkPartyPolicy {
  /** `alsoFrom` names pages that only this one caller takes sign-ins from. */
  admits(azp: unknown, alsoFrom?: readonly string[]): boolean;
}

/** Scheme and host only. Anything that is not a plain origin is not written down. */
function reportableOrigin(azp: unknown): string {
  return typeof azp === 'string' && azp.length <= MAX_ORIGIN_LENGTH
    && /^[a-z][a-z0-9+.-]{0,30}:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(azp) ? azp : 'unreadable';
}

export function createClerkPartyPolicy(config: ClerkPartiesConfig, deps: {
  now?: () => number;
  log?: (severity: LogSeverity, event: string, fields: LogFields) => void;
  count?: (outcome: ClerkPartyOutcome) => void;
} = {}): ClerkPartyPolicy {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? logEvent;
  const count = deps.count ?? ((outcome) => platformClerkPartyChecksTotal.inc({ mode: config.mode, outcome }));
  const parties = new Set(config.parties);
  // Capped: past the limit every new origin is counted under `others`.
  const reported = new Map<string, { since: number; count: number }>();

  function report(azp: unknown): void {
    const seen = reportableOrigin(azp);
    const origin = reported.has(seen) || reported.size < MAX_REPORTED_ORIGINS ? seen : 'others';
    const entry = reported.get(origin);
    const at = now();
    if (entry && at - entry.since < REPORT_INTERVAL_MS) {
      entry.count += 1;
      return;
    }
    // The count holds the checks since this origin's last line, this one included.
    log('WARNING', 'auth.clerk_party_unlisted', { mode: config.mode, origin, count: (entry?.count ?? 0) + 1 });
    reported.set(origin, { since: at, count: 0 });
  }

  return {
    admits(azp, alsoFrom = []) {
      if (azp === undefined || azp === null || azp === '') {
        count('absent');
        return true;
      }
      if (typeof azp === 'string' && (parties.has(azp) || alsoFrom.includes(azp))) {
        count('listed');
        return true;
      }
      count('unlisted');
      report(azp);
      return config.mode === 'watch';
    },
  };
}
