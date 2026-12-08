/**
 * What the Clerk membership webhook does for invites, in the transaction that projects the
 * membership (spec 2789 R-17; review #4128 round 2, P0-1 and P1-1).
 *
 * `prepare` runs before the transaction and reads the person's verified addresses from Clerk, only
 * when the organization has an email invite they could match. `apply` then, atomically with the
 * membership:
 * - uses up the live email invite sent to one of those addresses and applies its teams, or
 * - when the only match is an invite that Matrix revoked but Clerk never confirmed as revoked, and
 *   Clerk has now made a membership from it, queues the removal of exactly that membership. A
 *   membership the person holds through a Matrix join of their own is left alone.
 */
import { sql, type Kysely } from "kysely";
import type { MembershipProjectionHook } from "../organizations/commands.js";
import { CLERK_CLEANUP_MAX_ATTEMPTS, enqueueClerkCleanup, type ClerkCleanups } from "./clerk-cleanups.js";
import type { TeamOrgDatabase } from "./database.js";
import { recordEmailInviteJoin, type JoinUpstream } from "./join.js";

export function createTeamMembershipHook(deps: {
  db: Kysely<TeamOrgDatabase>;
  upstream?: Pick<JoinUpstream, "listVerifiedEmails">;
  cleanups?: Pick<ClerkCleanups, "run">;
  now?: () => Date;
}): MembershipProjectionHook {
  const now = deps.now ?? (() => new Date());
  return {
    async prepare({ organizationId, actorId }) {
      if (!deps.upstream) return null;
      const candidate = await deps.db.selectFrom("organization_invites").select("invite_id")
        .where("organization_id", "=", organizationId).where("kind", "<>", "link").where("state", "in", ["pending", "revoked"])
        .limit(1).executeTakeFirst();
      return candidate ? deps.upstream.listVerifiedEmails(actorId) : null;
    },
    async apply(transaction, input) {
      const emails = Array.isArray(input.prepared) ? input.prepared.filter((email): email is string => typeof email === "string") : [];
      if (emails.length === 0) return;
      const trx = transaction as unknown as Kysely<TeamOrgDatabase>;
      const at = now();
      if (await recordEmailInviteJoin(trx, { organizationId: input.organizationId, actorId: input.actorId, membershipId: input.membershipId, emails, now: at })) return;
      if (!input.created) return;
      const revoked = await trx.selectFrom("organization_invites as i").select("i.invite_id")
        .where("i.organization_id", "=", input.organizationId).where("i.kind", "<>", "link").where("i.state", "=", "revoked")
        .where("i.email_lower", "in", emails)
        .where((eb) => eb.exists(eb.selectFrom("organization_clerk_cleanups as c").select("c.cleanup_id")
          .whereRef("c.organization_id", "=", "i.organization_id").whereRef("c.target_id", "=", "i.clerk_invitation_id")
          .where("c.kind", "=", "revoke_invitation")))
        .limit(1).executeTakeFirst();
      if (revoked) await queueUnlessOwnJoin(trx, { ...input, now: at });
    },
    async committed(organizationId) {
      await deps.cleanups?.run({ organizationId });
    },
  };
}

/** Queues the removal of one membership (by its Clerk id), unless a Matrix join of the person's own stands on it. */
async function queueUnlessOwnJoin(trx: Kysely<TeamOrgDatabase>, input: { organizationId: string; actorId: string; membershipId: string; now: Date }) {
  const own = await trx.selectFrom("organization_invite_redemptions as r")
    .innerJoin("organization_invites as i", "i.invite_id", "r.invite_id").select("r.invite_id")
    .where("i.organization_id", "=", input.organizationId).where("r.actor_id", "=", input.actorId)
    .where((eb) => eb.or([eb("r.state", "=", "awaiting_upstream"), eb.and([eb("r.state", "=", "joined"), eb("r.membership_id", "=", input.membershipId)])]))
    .limit(1).executeTakeFirst();
  if (!own) await enqueueClerkCleanup(trx, { organizationId: input.organizationId, kind: "remove_membership", targetId: input.actorId, membershipId: input.membershipId, now: input.now });
}

/**
 * The same reconciliation without the webhook (it can be lost), run by the sweeper over revokes
 * Clerk never confirmed. Per revoke: refresh the projection, take the few active members who could
 * hold the invite's address (it is their shown address, or their membership appeared after the
 * revoke), confirm the address and read the membership at Clerk (outside any transaction), and
 * queue its removal as the webhook path does. The revoke is resolved once a holder was handled, or
 * once a verified member list has no holder. Otherwise it is tried again, up to the attempt limit.
 */
export async function sweepUnresolvedRevokes(deps: {
  db: Kysely<TeamOrgDatabase>;
  upstream?: Pick<JoinUpstream, "listVerifiedEmails" | "getMembership">;
  reconcile?(organizationId: string): Promise<{ verified: boolean }>;
  cleanups?: Pick<ClerkCleanups, "run">;
  now?: () => Date;
}, limit = 20): Promise<number> {
  const upstream = deps.upstream;
  if (!upstream) return 0;
  const now = (deps.now ?? (() => new Date()))();
  const rows = await deps.db.selectFrom("organization_clerk_cleanups as c")
    .innerJoin("organization_invites as i", (join) => join.onRef("i.organization_id", "=", "c.organization_id").onRef("i.clerk_invitation_id", "=", "c.target_id"))
    .select(["c.cleanup_id", "c.organization_id", "i.email_lower", "i.revoked_at"])
    .where("c.kind", "=", "revoke_invitation").where("c.state", "=", "failed").where("c.attempts", "<", CLERK_CLEANUP_MAX_ATTEMPTS)
    .where("i.state", "=", "revoked").orderBy("c.updated_at").limit(limit).execute();
  let resolved = 0;
  for (const row of rows) {
    const email = row.email_lower;
    if (!email) continue;
    try {
      // Counted before the Clerk calls, so a revoke that keeps failing here still runs out of attempts.
      await deps.db.updateTable("organization_clerk_cleanups").set({ attempts: sql`attempts + 1`, updated_at: now })
        .where("cleanup_id", "=", row.cleanup_id).where("state", "=", "failed").execute();
      const verified = (await deps.reconcile?.(row.organization_id))?.verified === true;
      const candidates = await deps.db.selectFrom("organization_memberships").select("actor_id")
        .where("organization_id", "=", row.organization_id).where("state", "=", "active")
        .where((eb) => eb.or([eb(sql<string>`lower(email)`, "=", email), eb("updated_at", ">=", row.revoked_at ?? now)]))
        .orderBy(sql`lower(email) = ${email} DESC NULLS LAST`).orderBy("updated_at", "desc").limit(10).execute();
      let handled = false;
      for (const { actor_id: actorId } of candidates) {
        if (!(await upstream.listVerifiedEmails(actorId)).includes(email)) continue;
        const membership = await upstream.getMembership(row.organization_id, actorId);
        if (membership) await deps.db.transaction().execute((trx) => queueUnlessOwnJoin(trx, { organizationId: row.organization_id, actorId, membershipId: membership.membershipId, now }));
        handled = true;
      }
      if (!handled && !verified) continue;
      await deps.db.deleteFrom("organization_clerk_cleanups").where("cleanup_id", "=", row.cleanup_id).where("state", "=", "failed").execute();
      resolved += 1;
      await deps.cleanups?.run({ organizationId: row.organization_id });
    } catch (error: unknown) {
      console.warn("[team] unresolved revoke sweep failed for one row", error instanceof Error ? error.name : "UnknownError");
    }
  }
  return resolved;
}
