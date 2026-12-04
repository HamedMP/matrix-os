import { z } from 'zod/v4';
import { readBoundedJsonBody } from '../bounded-json.js';

/**
 * Spec 2731 §7 (ENG-623): bounded, schema-parsed reads from Clerk and
 * PostHog for the fleet admin VM detail. Secrets stay here; callers only see
 * projected fields. Every call has its own timeout and never follows a
 * redirect. Failures throw; the route maps them to a generic `unavailable`.
 */

export const FLEET_EXTERNAL_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 256 * 1024;

type FetchLike = typeof fetch;

/** Reads at most MAX_RESPONSE_BYTES of a JSON body (shared with other bounded provider reads). */
export function readBoundedJson(res: Response, maxBytes = MAX_RESPONSE_BYTES): Promise<unknown> {
  return readBoundedJsonBody(res, maxBytes);
}

const epochMs = z.number().int().nonnegative().nullable().optional();
const ClerkEmailSchema = z.object({ id: z.string().max(128), email_address: z.string().max(254) });
const ClerkUserSchema = z.object({
  id: z.string().max(160),
  first_name: z.string().max(120).nullable().optional(),
  last_name: z.string().max(120).nullable().optional(),
  primary_email_address_id: z.string().max(128).nullable().optional(),
  email_addresses: z.array(ClerkEmailSchema).max(50).optional(),
  created_at: epochMs,
  last_sign_in_at: epochMs,
  banned: z.boolean().optional(),
  locked: z.boolean().optional(),
});

export interface FleetClerkUser {
  name: string | null;
  email: string | null;
  createdAt: string | null;
  lastSignInAt: string | null;
  banned: boolean;
  locked: boolean;
}

export interface FleetClerkAdapter {
  getUser(clerkUserId: string, signal?: AbortSignal): Promise<FleetClerkUser | null>;
  /** At most five ids, for list search by email. */
  findUserIdsByEmail(email: string, signal?: AbortSignal): Promise<string[]>;
}

const toIso = (ms: number | null | undefined) => (typeof ms === 'number' ? new Date(ms).toISOString() : null);

export function createFleetClerkAdapter(options: { secretKey: string; fetchImpl?: FetchLike }): FleetClerkAdapter {
  const fetchImpl = options.fetchImpl ?? fetch;
  async function get(path: string, signal?: AbortSignal): Promise<Response> {
    const timeout = AbortSignal.timeout(FLEET_EXTERNAL_TIMEOUT_MS);
    return fetchImpl(`https://api.clerk.com/v1${path}`, {
      headers: { authorization: `Bearer ${options.secretKey}`, accept: 'application/json' },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      redirect: 'error',
    });
  }
  return {
    async getUser(clerkUserId, signal) {
      const res = await get(`/users/${encodeURIComponent(clerkUserId)}`, signal);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`clerk_status_${res.status}`);
      const user = ClerkUserSchema.parse(await readBoundedJson(res));
      const primary = user.email_addresses?.find((e) => e.id === user.primary_email_address_id) ?? user.email_addresses?.[0];
      const name = [user.first_name, user.last_name].filter((part): part is string => Boolean(part)).join(' ');
      return {
        name: name.length > 0 ? name : null,
        email: primary?.email_address ?? null,
        createdAt: toIso(user.created_at),
        lastSignInAt: toIso(user.last_sign_in_at),
        banned: user.banned === true,
        locked: user.locked === true,
      };
    },
    async findUserIdsByEmail(email, signal) {
      const params = new URLSearchParams({ email_address: email, limit: '5' });
      const res = await get(`/users?${params.toString()}`, signal);
      if (!res.ok) throw new Error(`clerk_status_${res.status}`);
      const users = z.array(z.object({ id: z.string().regex(/^user_[A-Za-z0-9]{1,128}$/) })).max(5).parse(await readBoundedJson(res));
      return users.map((u) => u.id);
    },
  };
}

// ---------------------------------------------------------------------------
// PostHog (server-side query API, one fixed HogQL query)

export interface FleetPostHogSummary {
  lastSeenAt: string | null;
  events7d: number;
  sessions7d: number;
  recent: Array<{ event: string; at: string }>;
}

export interface FleetPostHogAdapter {
  summary(distinctId: string, signal?: AbortSignal): Promise<FleetPostHogSummary>;
}

const HogQlResultSchema = z.object({ results: z.array(z.array(z.unknown()).max(8)).max(25) });

export function createFleetPostHogAdapter(options: {
  apiHost: string;
  projectId: string;
  queryKey: string;
  fetchImpl?: FetchLike;
}): FleetPostHogAdapter {
  const fetchImpl = options.fetchImpl ?? fetch;
  const base = options.apiHost.replace(/\/+$/, '');
  async function query(hogql: string, values: Record<string, string>, signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(FLEET_EXTERNAL_TIMEOUT_MS);
    const res = await fetchImpl(`${base}/api/projects/${encodeURIComponent(options.projectId)}/query/`, {
      method: 'POST',
      headers: { authorization: `Bearer ${options.queryKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query: { kind: 'HogQLQuery', query: hogql, values } }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      redirect: 'error',
    });
    if (!res.ok) throw new Error(`posthog_status_${res.status}`);
    return HogQlResultSchema.parse(await readBoundedJson(res)).results;
  }
  return {
    async summary(distinctId, signal) {
      // The id is passed as a bound value, never interpolated into HogQL.
      const [totals, recent] = await Promise.all([
        query(
          `SELECT max(timestamp), count(), count(DISTINCT $session_id) FROM events
           WHERE distinct_id = {id} AND timestamp > now() - INTERVAL 7 DAY`,
          { id: distinctId }, signal,
        ),
        query(
          `SELECT event, timestamp FROM events WHERE distinct_id = {id} AND timestamp > now() - INTERVAL 7 DAY
           ORDER BY timestamp DESC LIMIT 20`,
          { id: distinctId }, signal,
        ),
      ]);
      const row = totals[0] ?? [];
      const at = (value: unknown) => {
        if (typeof value !== 'string') return null;
        const ms = Date.parse(value);
        return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
      };
      return {
        lastSeenAt: at(row[0]),
        events7d: Math.max(0, Math.trunc(Number(row[1] ?? 0)) || 0),
        sessions7d: Math.max(0, Math.trunc(Number(row[2] ?? 0)) || 0),
        recent: recent.flatMap((r) => {
          const when = at(r[1]);
          return typeof r[0] === 'string' && when ? [{ event: r[0].slice(0, 200), at: when }] : [];
        }),
      };
    },
  };
}

/** A Clerk API rejection, with its HTTP status so a definite refusal (for example 404) can end the action. */
export class FleetClerkError extends Error {
  constructor(readonly statusCode: number) {
    super(`clerk_status_${statusCode}`);
    this.name = 'FleetClerkError';
  }
}

/** Clerk ban and unban (spec 2731 §7.3). Both are idempotent at Clerk, so a retry is safe. */
export function createFleetClerkActions(options: { secretKey: string; fetchImpl?: FetchLike }) {
  const fetchImpl = options.fetchImpl ?? fetch;
  return {
    async setBanned(clerkUserId: string, banned: boolean): Promise<void> {
      const res = await fetchImpl(`https://api.clerk.com/v1/users/${encodeURIComponent(clerkUserId)}/${banned ? 'ban' : 'unban'}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${options.secretKey}`, accept: 'application/json' },
        signal: AbortSignal.timeout(FLEET_EXTERNAL_TIMEOUT_MS),
        redirect: 'error',
      });
      if (!res.ok) throw new FleetClerkError(res.status);
    },
  };
}
