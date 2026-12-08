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
import type { Kysely } from "kysely";
import type { MembershipProjectionHook } from "../organizations/commands.js";
import { enqueueClerkCleanup, type ClerkCleanups } from "./clerk-cleanups.js";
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
      if (!revoked) return;
      const own = await trx.selectFrom("organization_invite_redemptions as r")
        .innerJoin("organization_invites as i", "i.invite_id", "r.invite_id").select("r.invite_id")
        .where("i.organization_id", "=", input.organizationId).where("r.actor_id", "=", input.actorId)
        .where((eb) => eb.or([eb("r.state", "=", "awaiting_upstream"), eb.and([eb("r.state", "=", "joined"), eb("r.membership_id", "=", input.membershipId)])]))
        .limit(1).executeTakeFirst();
      if (!own) await enqueueClerkCleanup(trx, { organizationId: input.organizationId, kind: "remove_membership", targetId: input.actorId, membershipId: input.membershipId, now: at });
    },
    async committed(organizationId) {
      await deps.cleanups?.run({ organizationId });
    },
  };
}
