import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import type { ClerkInvitationSnapshot } from "../organizations/roles.js";
import { recordOrgAudit } from "./audit.js";
import type { TeamOrgDatabase } from "./database.js";
import { generateInviteCode, hashInviteCode } from "./invite-codes.js";
import { lockMembershipProjection, settleAcceptedInvites } from "./membership-hook.js";

/** Only Clerk observations change the state of an email invitation. */
export async function mirrorClerkInvitation(db: Kysely<TeamOrgDatabase>, snapshot: ClerkInvitationSnapshot, audit?: {
  actorId: string; subjectRef: string; action: "team.invite.created" | "team.invite.resent";
}) {
  return db.transaction().execute(async (trx) => {
    await lockMembershipProjection(trx, snapshot.organizationId);
    // Correlate a webhook that arrives before the create response with the staged Matrix extras.
    if (snapshot.matrixInviteId) {
      await trx.updateTable("organization_invites").set({ clerk_invitation_id: snapshot.invitationId })
        .where("invite_id", "=", snapshot.matrixInviteId).where("organization_id", "=", snapshot.organizationId)
        .where("email_lower", "=", snapshot.emailAddress).where("clerk_invitation_id", "is", null)
        .where((eb) => eb.not(eb.exists(eb.selectFrom("organization_invites as existing").select("existing.invite_id")
          .where("existing.clerk_invitation_id", "=", snapshot.invitationId)))).execute();
    }
    const code = generateInviteCode();
    const mirror = {
      state: snapshot.status === "accepted" ? "exhausted" as const : snapshot.status,
      use_count: snapshot.status === "accepted" ? 1 : 0,
      clerk_updated_at: snapshot.sourceUpdatedAt,
      clerk_accepted_at: snapshot.status === "accepted" ? snapshot.sourceUpdatedAt : null,
      revoked_at: snapshot.status === "revoked" ? snapshot.sourceUpdatedAt : null,
      accepted_actor_id: snapshot.actorId ?? null,
      role: snapshot.role === "org:admin" ? "org:admin" as const : "org:member" as const,
      created_at: snapshot.createdAt, expires_at: snapshot.expiresAt,
    };
    const row = await trx.insertInto("organization_invites").values({
      invite_id: randomUUID(), organization_id: snapshot.organizationId, kind: "email", email_lower: snapshot.emailAddress,
      clerk_invitation_id: snapshot.invitationId, created_by: "system:clerk", max_uses: 1,
      code_hash: hashInviteCode(code), code_preview: code.slice(0, 4), ...mirror,
    }).onConflict((conflict) => conflict.column("clerk_invitation_id").doUpdateSet({
      ...mirror,
      revoked_at: sql`coalesce(EXCLUDED.revoked_at, organization_invites.revoked_at)`,
      clerk_accepted_at: sql`coalesce(organization_invites.clerk_accepted_at, EXCLUDED.clerk_accepted_at)`,
      accepted_actor_id: sql`coalesce(EXCLUDED.accepted_actor_id, organization_invites.accepted_actor_id)`,
      revision: sql`organization_invites.revision + 1`,
    }).where("organization_invites.organization_id", "=", snapshot.organizationId)
      .where((eb) => eb.or([
        eb("organization_invites.clerk_updated_at", "is", null),
        eb("organization_invites.clerk_updated_at", "<", snapshot.sourceUpdatedAt),
        eb.and([eb("organization_invites.clerk_updated_at", "=", snapshot.sourceUpdatedAt),
          eb("organization_invites.state", "=", "pending"), eb.val(snapshot.status !== "pending")]),
      ])))
      .returning("invite_id").executeTakeFirst();
    if (audit) await recordOrgAudit(trx, { ...audit, organizationId: snapshot.organizationId });
    if (!row) {
      // The newest observation controls the displayed state. Older terminal events can still supply
      // missing facts about this invitation, including the revoke time for a later successful join.
      const current = trx.updateTable("organization_invites").where("clerk_invitation_id", "=", snapshot.invitationId)
        .where("organization_id", "=", snapshot.organizationId);
      if (snapshot.status === "revoked") {
        await current.set({ revoked_at: snapshot.sourceUpdatedAt, revision: sql`revision + 1` })
          .where((eb) => eb.or([eb("revoked_at", "is", null), eb("revoked_at", ">", snapshot.sourceUpdatedAt)])).execute();
      } else if (snapshot.status === "accepted" && snapshot.actorId) {
        await current.set({ accepted_actor_id: snapshot.actorId, clerk_accepted_at: snapshot.sourceUpdatedAt, revision: sql`revision + 1` })
          .where("accepted_actor_id", "is", null).execute();
      }
      return "stale" as const;
    }
    if (snapshot.status === "accepted") {
      await settleAcceptedInvites(trx, { organizationId: snapshot.organizationId, actorId: snapshot.actorId });
    }
    return "applied" as const;
  });
}
