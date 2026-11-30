/**
 * Linear users for Control Tower's linked accounts (spec 2730 "Who can do
 * what"): whether a Matrix person's email names exactly one user in the
 * owner's Linear workspace, and one lookup by email for the owner's manual
 * link. Emails come from the platform's own records and never leave it; the
 * answers carry only a status and Linear's display name.
 *
 * Lookups are cached per workspace and email (bounded LRU, 10 min TTL; Linear
 * failures are not cached), run at most four at a time, and one listing makes
 * at most `LINEAR_PEOPLE_LOOKUPS_PER_LISTING` uncached calls: the rest answer
 * `unknown` until a later load fills the cache. A listing resolves one access
 * token for all its lookups (at most one refresh). A listing answers within
 * `LINEAR_PEOPLE_LISTING_DEADLINE_MS` (under the gateway's 10 s request
 * timeout): lookups still running then answer `unknown` and only fill the cache.
 * The owner's manual lookup (token refresh plus user query) answers within
 * `LINEAR_PEOPLE_LOOKUP_DEADLINE_MS`, also under that timeout: past it the
 * answer is `unavailable` and a late result only fills the cache for a retry.
 */
import type { LinearAgentApi } from "./api.js";
import type { FactoryLinearRepository, LinearInstallationRow } from "./repository.js";
import type { LinearTokenSource } from "./tokens.js";

export const LINEAR_PEOPLE_CACHE_MAX = 512;
export const LINEAR_PEOPLE_CACHE_TTL_MS = 10 * 60 * 1000;
export const LINEAR_PEOPLE_LOOKUPS_PER_LISTING = 40;
export const LINEAR_PEOPLE_LISTING_DEADLINE_MS = 5_000;
export const LINEAR_PEOPLE_LOOKUP_DEADLINE_MS = 7_000;
const CONCURRENCY = 4;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}$/;

export type LinearPersonStatus = { status: "matched" | "not_matched" | "not_connected" | "unknown"; displayName: string | null };
export type LinearUserLookup =
  | { kind: "found"; organizationId: string; linearUserId: string; displayName: string }
  | { kind: "not_found" }
  | { kind: "not_connected" }
  | { kind: "unavailable" };

export interface LinearPeople {
  /** Per actor: the Linear user their email names in the owner's workspace. */
  statusFor(ownerId: string, people: ReadonlyArray<{ actorId: string; email: string | null }>): Promise<Map<string, LinearPersonStatus>>;
  /** One user in the owner's workspace by email (the owner's manual link). */
  lookup(ownerId: string, email: string): Promise<LinearUserLookup>;
}

type Found = { id: string; name: string } | null;

export function createLinearPeople(options: {
  api: Pick<LinearAgentApi, "userForEmail">;
  tokens: LinearTokenSource;
  repository: Pick<FactoryLinearRepository, "listOwnerInstallations">;
  now?: () => number;
  log?: (message: string) => void;
  /** Shared deadline for one `statusFor` listing (tests shorten it). */
  listingDeadlineMs?: number;
  /** Deadline for one manual `lookup`, refresh and query together (tests shorten it). */
  lookupDeadlineMs?: number;
}): LinearPeople {
  const listingDeadlineMs = options.listingDeadlineMs ?? LINEAR_PEOPLE_LISTING_DEADLINE_MS;
  const lookupDeadlineMs = options.lookupDeadlineMs ?? LINEAR_PEOPLE_LOOKUP_DEADLINE_MS;
  const now = options.now ?? Date.now;
  const log = options.log ?? ((message: string) => console.warn(`[factory-linear] ${message}`));
  const cache = new Map<string, { user: Found; expiresAt: number }>();

  const normalize = (email: string | null): string | null => {
    const value = email?.trim().toLowerCase();
    return value && EMAIL.test(value) ? value : null;
  };

  function cached(key: string): { user: Found } | undefined {
    const entry = cache.get(key);
    cache.delete(key);
    if (!entry || entry.expiresAt <= now()) return undefined;
    cache.set(key, entry);
    return entry;
  }

  async function find(organizationId: string, token: () => Promise<string>, email: string): Promise<Found> {
    if (!options.api.userForEmail) throw new Error("LinearUserLookupUnavailable");
    const accessToken = await token();
    const user = await options.api.userForEmail({ accessToken, email });
    cache.set(`${organizationId}:${email}`, { user, expiresAt: now() + LINEAR_PEOPLE_CACHE_TTL_MS });
    while (cache.size > LINEAR_PEOPLE_CACHE_MAX) cache.delete(cache.keys().next().value!);
    return user;
  }

  async function installationOf(ownerId: string): Promise<LinearInstallationRow | null> {
    // Phase 1: one workspace per owner; the first active one serves.
    return (await options.repository.listOwnerInstallations(ownerId))[0] ?? null;
  }

  return {
    async statusFor(ownerId, people) {
      const result = new Map<string, LinearPersonStatus>();
      const installation = await installationOf(ownerId);
      if (!installation) {
        for (const person of people) result.set(person.actorId, { status: "not_connected", displayName: null });
        return result;
      }
      const pending: Array<{ actorId: string; email: string }> = [];
      for (const person of people) {
        const email = normalize(person.email);
        if (!email) { result.set(person.actorId, { status: "not_matched", displayName: null }); continue; }
        const hit = cached(`${installation.organization_id}:${email}`);
        if (hit) result.set(person.actorId, hit.user ? { status: "matched", displayName: hit.user.name } : { status: "not_matched", displayName: null });
        else if (pending.length < LINEAR_PEOPLE_LOOKUPS_PER_LISTING) pending.push({ actorId: person.actorId, email });
        else result.set(person.actorId, { status: "unknown", displayName: null });
      }
      if (pending.length === 0) return result;
      // One token per listing: the installation row is read once, so after a refresh it still holds the old
      // tokens, and asking the token source again would refresh again with a rotated-away refresh token.
      let token: Promise<string> | undefined;
      const listingToken = () => (token ??= options.tokens.accessToken(installation));
      // Past the deadline workers take no new lookups and leave the returned map alone;
      // a lookup already running still finishes and fills the cache.
      let expired = false;
      let next = 0;
      const worker = async () => {
        while (!expired && next < pending.length) {
          const item = pending[next++]!;
          let status: LinearPersonStatus;
          try {
            const user = await find(installation.organization_id, listingToken, item.email);
            status = user ? { status: "matched", displayName: user.name } : { status: "not_matched", displayName: null };
          } catch (error) {
            log(`linked account lookup failed: ${error instanceof Error ? error.name : "UnknownError"}`);
            status = { status: "unknown", displayName: null };
          }
          if (!expired) result.set(item.actorId, status);
        }
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<void>((resolve) => { timer = setTimeout(resolve, listingDeadlineMs); });
      try {
        await Promise.race([Promise.all(Array.from({ length: Math.min(CONCURRENCY, pending.length) }, worker)), deadline]);
      } finally {
        expired = true;
        clearTimeout(timer);
      }
      for (const item of pending) if (!result.has(item.actorId)) result.set(item.actorId, { status: "unknown", displayName: null });
      return result;
    },

    async lookup(ownerId, raw) {
      const email = normalize(raw);
      if (!email) return { kind: "not_found" };
      const installation = await installationOf(ownerId);
      if (!installation) return { kind: "not_connected" };
      // A late result cached by an earlier timed-out lookup answers the owner's retry at once.
      const hit = cached(`${installation.organization_id}:${email}`);
      if (hit) {
        return hit.user
          ? { kind: "found", organizationId: installation.organization_id, linearUserId: hit.user.id, displayName: hit.user.name }
          : { kind: "not_found" };
      }
      const lookupTimedOut = Symbol("lookupTimedOut");
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<typeof lookupTimedOut>((resolve) => { timer = setTimeout(() => resolve(lookupTimedOut), lookupDeadlineMs); });
      // A lookup still running at the deadline keeps going and fills the cache for the owner's retry.
      const running = find(installation.organization_id, () => options.tokens.accessToken(installation), email);
      try {
        const user = await Promise.race([running, deadline]);
        if (user === lookupTimedOut) {
          running.catch((error: unknown) => log(`late manual Linear lookup failed: ${error instanceof Error ? error.name : "UnknownError"}`));
          log("manual Linear lookup timed out");
          return { kind: "unavailable" };
        }
        return user ? { kind: "found", organizationId: installation.organization_id, linearUserId: user.id, displayName: user.name } : { kind: "not_found" };
      } catch (error) {
        log(`manual Linear lookup failed: ${error instanceof Error ? error.name : "UnknownError"}`);
        return { kind: "unavailable" };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
