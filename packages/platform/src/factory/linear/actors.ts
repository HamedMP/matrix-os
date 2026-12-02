/**
 * Linear author → Matrix actor (spec 2730 "Who can do what"). The platform
 * resolves who wrote a Linear event before forwarding it, as the Slack path
 * does, so the owner's main computer decides project membership from a Matrix
 * user id instead of an email it cannot map:
 * - the owner's own Linear user (learned at install or on first match) is the owner;
 * - otherwise the author's email (from the payload, else fetched with the
 *   installation token) must name exactly one current member of the owner's
 *   Clerk organizations.
 * An author no lookup can place resolves to null ("anyone else"). A lookup that
 * failed (Linear, token or directory unavailable) throws `LinearActorLookupError`
 * instead, so the forwarder keeps the event pending for recovery rather than
 * forwarding a member as a non-member.
 */
import type { LinearAgentApi } from "./api.js";
import type { FactoryLinearRepository, LinearInstallationRow } from "./repository.js";
import type { LinearTokenSource } from "./tokens.js";
import type { NormalizedLinearAuthor } from "./webhook.js";

export const LINEAR_EMAIL_CACHE_MAX = 256;
export const LINEAR_EMAIL_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_MATCHES = 8;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}$/;

/** The author could not be looked up now; not the same as "not a member". */
export class LinearActorLookupError extends Error {
  constructor() {
    super("Linear author lookup unavailable");
    this.name = "LinearActorLookupError";
  }
}

export interface LinearActorDirectory {
  /** The owner's primary Matrix (Clerk) email, lower-cased, or null. */
  ownerEmail(ownerId: string): Promise<string | null>;
  /** The Matrix user id of the one current member of the owner's organizations with this email, or null. */
  memberForEmail(input: { ownerId: string; email: string }): Promise<string | null>;
}

export interface LinearActorResolver {
  /** Throws `LinearActorLookupError` when a lookup failed, so the caller retries instead of treating the author as unknown. */
  resolve(installation: LinearInstallationRow, author: NormalizedLinearAuthor | null): Promise<string | null>;
  /** The owner's own Linear user id, looked up by the owner's email at install; null when not found. */
  ownerLinearUser(input: { ownerId: string; accessToken: string }): Promise<string | null>;
}

const normalize = (email: string | null | undefined): string | null => {
  const value = email?.trim().toLowerCase();
  return value && EMAIL.test(value) ? value : null;
};

export function createLinearActorResolver(options: {
  api: Pick<LinearAgentApi, "userEmail"> & Partial<Pick<LinearAgentApi, "userIdForEmail">>;
  tokens: LinearTokenSource;
  repository: Pick<FactoryLinearRepository, "recordOwnerLinearUser">;
  directory: LinearActorDirectory;
  now?: () => number;
  log?: (message: string) => void;
}): LinearActorResolver {
  const now = options.now ?? Date.now;
  const log = options.log ?? ((message: string) => console.warn(`[factory-linear] ${message}`));
  // Linear user → email (or null), per workspace; bounded LRU with a TTL.
  const emails = new Map<string, { email: string | null; expiresAt: number }>();

  async function emailOf(installation: LinearInstallationRow, author: NormalizedLinearAuthor): Promise<string | null> {
    const given = normalize(author.email);
    if (given) return given;
    const key = `${installation.organization_id}:${author.linearUserId}`;
    const cached = emails.get(key);
    emails.delete(key);
    if (cached && cached.expiresAt > now()) {
      emails.set(key, cached);
      return cached.email;
    }
    const accessToken = await options.tokens.accessToken(installation);
    const email = normalize(await options.api.userEmail({ accessToken, userId: author.linearUserId }));
    emails.set(key, { email, expiresAt: now() + LINEAR_EMAIL_CACHE_TTL_MS });
    while (emails.size > LINEAR_EMAIL_CACHE_MAX) emails.delete(emails.keys().next().value!);
    return email;
  }

  return {
    async resolve(installation, author) {
      if (!author) return null;
      const ownerId = installation.owner_id;
      if (installation.owner_linear_user_id && author.linearUserId === installation.owner_linear_user_id) return ownerId;
      try {
        const email = await emailOf(installation, author);
        if (!email) return null;
        if (!installation.owner_linear_user_id && normalize(await options.directory.ownerEmail(ownerId)) === email) {
          await options.repository.recordOwnerLinearUser(installation.organization_id, ownerId, author.linearUserId);
          return ownerId;
        }
        return await options.directory.memberForEmail({ ownerId, email });
      } catch (error) {
        log(`author lookup failed; keeping the event for a retry: ${error instanceof Error ? error.name : "UnknownError"}`);
        throw new LinearActorLookupError();
      }
    },
    async ownerLinearUser({ ownerId, accessToken }) {
      try {
        const email = normalize(await options.directory.ownerEmail(ownerId));
        if (!email || !options.api.userIdForEmail) return null;
        return await options.api.userIdForEmail({ accessToken, email });
      } catch (error) {
        log(`owner Linear user lookup failed: ${error instanceof Error ? error.name : "UnknownError"}`);
        return null;
      }
    },
  };
}

/**
 * `memberForEmail` over the platform organization tables: the owner's
 * organizations, the active memberships with that email, then a fresh
 * membership check. An email that names two different people, or a search
 * that hit its bound, maps to no one.
 */
export function createOwnerOrganizationMemberLookup(ports: {
  listOrganizationIds(ownerId: string): Promise<string[]>;
  findMembersByEmail(input: { organizationIds: readonly string[]; email: string; limit: number }): Promise<Array<{ organizationId: string; actorId: string }>>;
  isCurrentMember(input: { organizationId: string; actorId: string }): Promise<boolean>;
}): LinearActorDirectory["memberForEmail"] {
  return async ({ ownerId, email }) => {
    const organizationIds = await ports.listOrganizationIds(ownerId);
    if (organizationIds.length === 0) return null;
    // Ask for one row past the bound: a full page means the search may have
    // missed another person with this email, so the email maps to no one.
    const matches = await ports.findMembersByEmail({ organizationIds, email, limit: MAX_MATCHES + 1 });
    if (matches.length > MAX_MATCHES) return null;
    const actors = new Set(matches.map((match) => match.actorId));
    if (actors.size !== 1) return null;
    for (const match of matches) {
      if (await ports.isCurrentMember(match)) return match.actorId;
    }
    return null;
  };
}
