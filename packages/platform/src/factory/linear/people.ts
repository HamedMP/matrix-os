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
 * `unknown` until a later load fills the cache.
 */
import type { LinearAgentApi } from "./api.js";
import type { FactoryLinearRepository, LinearInstallationRow } from "./repository.js";
import type { LinearTokenSource } from "./tokens.js";

export const LINEAR_PEOPLE_CACHE_MAX = 512;
export const LINEAR_PEOPLE_CACHE_TTL_MS = 10 * 60 * 1000;
export const LINEAR_PEOPLE_LOOKUPS_PER_LISTING = 40;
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
}): LinearPeople {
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

  async function find(installation: LinearInstallationRow, email: string): Promise<Found> {
    if (!options.api.userForEmail) throw new Error("LinearUserLookupUnavailable");
    const accessToken = await options.tokens.accessToken(installation);
    const user = await options.api.userForEmail({ accessToken, email });
    cache.set(`${installation.organization_id}:${email}`, { user, expiresAt: now() + LINEAR_PEOPLE_CACHE_TTL_MS });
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
      let next = 0;
      const worker = async () => {
        while (next < pending.length) {
          const item = pending[next++]!;
          try {
            const user = await find(installation, item.email);
            result.set(item.actorId, user ? { status: "matched", displayName: user.name } : { status: "not_matched", displayName: null });
          } catch (error) {
            log(`linked account lookup failed: ${error instanceof Error ? error.name : "UnknownError"}`);
            result.set(item.actorId, { status: "unknown", displayName: null });
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pending.length) }, worker));
      return result;
    },

    async lookup(ownerId, raw) {
      const email = normalize(raw);
      if (!email) return { kind: "not_found" };
      const installation = await installationOf(ownerId);
      if (!installation) return { kind: "not_connected" };
      try {
        const user = await find(installation, email);
        return user ? { kind: "found", organizationId: installation.organization_id, linearUserId: user.id, displayName: user.name } : { kind: "not_found" };
      } catch (error) {
        log(`manual Linear lookup failed: ${error instanceof Error ? error.name : "UnknownError"}`);
        return { kind: "unavailable" };
      }
    },
  };
}
