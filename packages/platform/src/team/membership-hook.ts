/**
 * What the Clerk membership webhook does for invites, in the transaction that projects the
 * membership (spec 2789 R-17; review #4128 round 2, P0-1 and P1-1).
 *
 * `prepare` runs before the transaction and reads the person's verified addresses from Clerk, only
 * when the organization has an email invite they could match. `apply` then, atomically with the
 * membership:
 * - quarantines a membership that may come from a revoked or superseded invite,
 * - otherwise uses up the live email invite and applies its teams.
 */
import { sql, type Kysely } from "kysely";
import type { MembershipProjectionHook } from "../organizations/commands.js";
import type { MembershipSnapshot } from "../organizations/roles.js";
import { CLERK_CLEANUP_MAX_ATTEMPTS, type ClerkCleanups } from "./clerk-cleanups.js";
import type { TeamOrgDatabase } from "./database.js";
import { recordEmailInviteJoin, type JoinUpstream } from "./join.js";
import { lockMembershipProjection, membershipIsQuarantined, queueMembershipReview } from "./membership-reviews.js";
import { TEAM_MAX_MEMBERS } from "@matrix-os/contracts";

type Projected = { organizationId: string; actorId: string; membershipId: string };
const MAX_RECONCILE_EMAIL_LOOKUPS = 4;

function suspectEmailInvites(trx: Kysely<TeamOrgDatabase>, organizationId: string) {
  return trx.selectFrom("organization_invites as i").select("i.invite_id")
    .where("i.organization_id", "=", organizationId).where("i.kind", "<>", "link")
    .where((eb) => eb.or([
      eb.and([eb("i.state", "=", "revoked"), eb("i.clerk_invitation_id", "is", null), eb("i.expires_at", ">", new Date())]),
      eb.exists(eb.selectFrom("organization_clerk_cleanups as c").select("c.cleanup_id")
        .whereRef("c.organization_id", "=", "i.organization_id").where("c.kind", "=", "revoke_invitation")
        .where((cb) => cb.or([cb("c.invite_id", "=", cb.ref("i.invite_id")), cb("c.target_id", "=", cb.ref("i.clerk_invitation_id"))]))
        .where(sql<boolean>`(i.state IN ('revoked', 'expired') OR c.target_id IS DISTINCT FROM i.clerk_invitation_id)`)),
    ]));
}

export function createTeamMembershipHook(deps: {
  db: Kysely<TeamOrgDatabase>;
  upstream?: Pick<JoinUpstream, "listVerifiedEmails">;
  cleanups?: Pick<ClerkCleanups, "run">;
  now?: () => Date;
}): MembershipProjectionHook & {
  prepareReconcile(organizationId: string, members: readonly MembershipSnapshot[]): Promise<(executor: MembershipProjectionHookTransaction, member: Projected) => Promise<void>>;
} {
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
      const emails = Array.isArray(input.prepared) ? input.prepared.filter((email): email is string => typeof email === "string") : undefined;
      const trx = transaction as unknown as Kysely<TeamOrgDatabase>;
      const at = now();
      if (await reviewProjectedMember(trx, input, at, input.created ? emails : [])) return;
      if (emails?.length) await recordEmailInviteJoin(trx, { ...input, emails, now: at });
    },
    async prepareReconcile(organizationId, members) {
      // Only new Clerk identities can belong to a delayed invitation. Verify a bounded batch;
      // candidates without verified addresses stay quarantined until reviewed.
      const checked = new Map<string, { membershipId: string; emails: string[] }>();
      const upstream = deps.upstream;
      if (upstream && await suspectEmailInvites(deps.db, organizationId).limit(1).executeTakeFirst()) {
        const existing = await deps.db.selectFrom("organization_memberships").select(["actor_id", "membership_id"])
          .where("organization_id", "=", organizationId).where("state", "=", "active").limit(TEAM_MAX_MEMBERS).execute();
        const known = new Map(existing.map((row) => [row.actor_id, row.membership_id]));
        const candidates = members.filter((member) => known.get(member.actorId) !== member.membershipId).slice(0, MAX_RECONCILE_EMAIL_LOOKUPS);
        await Promise.all(candidates.map(async (member) => {
          try {
            checked.set(member.actorId, { membershipId: member.membershipId, emails: await upstream.listVerifiedEmails(member.actorId) });
          } catch (error: unknown) {
            console.warn("[team] membership review address lookup failed", error instanceof Error ? error.name : "UnknownError");
          }
        }));
      }
      return async (executor, member) => {
        const evidence = checked.get(member.actorId);
        await reviewProjectedMember(executor as unknown as Kysely<TeamOrgDatabase>, member, now(),
          evidence?.membershipId === member.membershipId ? evidence.emails : undefined);
      };
    },
    async committed(organizationId) {
      await deps.cleanups?.run({ organizationId });
    },
  };
}

type MembershipProjectionHookTransaction = Parameters<MembershipProjectionHook["apply"]>[0];

function memberJoins(trx: Kysely<TeamOrgDatabase>, input: Projected) {
  return trx.selectFrom("organization_invite_redemptions as r")
    .innerJoin("organization_invites as i", "i.invite_id", "r.invite_id").select("r.invite_id")
    .where("i.organization_id", "=", input.organizationId).where("r.actor_id", "=", input.actorId);
}

async function reviewProjectedMember(trx: Kysely<TeamOrgDatabase>, input: Projected, now: Date, emails: string[] | undefined): Promise<boolean> {
  if (await membershipIsQuarantined(trx, input)) {
    await queueMembershipReview(trx, { organizationId: input.organizationId, actorId: input.actorId, now, needsReview: true });
    return true;
  }
  const joins = memberJoins(trx, input);
  if (await joins.where("r.state", "=", "joined").where("r.membership_id", "=", input.membershipId).limit(1).executeTakeFirst()) return false;
  const revoked = await joins.where("i.state", "=", "revoked").where("r.state", "=", "awaiting_upstream")
    .where("r.member_at_first_claim", "=", false).limit(1).executeTakeFirst();
  let matches = suspectEmailInvites(trx, input.organizationId);
  if (emails) matches = matches.where("i.email_lower", "in", emails.length ? emails : [""]);
  const inviteId = revoked?.invite_id ?? (await matches.limit(1).executeTakeFirst())?.invite_id;
  if (!inviteId) return false;
  // An email or outstanding claim can identify a case for review. It cannot prove who created it.
  await queueMembershipReview(trx, { organizationId: input.organizationId, actorId: input.actorId, inviteId, now, needsReview: true });
  return true;
}

/**
 * The same reconciliation without the webhook (it can be lost), run by the sweeper over revokes
 * Clerk never confirmed. Per revoke: refresh the projection, take the few active members who could
 * hold the invite's address (it is their shown address, or their membership appeared after the
 * revoke), confirm the address and read the membership at Clerk (outside any transaction), and
 * quarantine it as the webhook path does. The revoke is resolved once a holder was handled, or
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
    .innerJoin("organization_invites as i", (join) => join.onRef("i.organization_id", "=", "c.organization_id")
      .on((eb) => eb.or([eb("i.invite_id", "=", eb.ref("c.invite_id")), eb("i.clerk_invitation_id", "=", eb.ref("c.target_id"))])))
    .select(["c.cleanup_id", "c.organization_id", "i.email_lower", "i.revoked_at"])
    .where("c.kind", "=", "revoke_invitation").where("c.state", "=", "failed").where("c.attempts", "<", CLERK_CLEANUP_MAX_ATTEMPTS)
    .where(sql<boolean>`(i.state IN ('revoked', 'expired') OR c.target_id IS DISTINCT FROM i.clerk_invitation_id)`)
    .orderBy("c.updated_at").limit(limit).execute();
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
        if (membership) await deps.db.transaction().execute(async (trx) => {
          await lockMembershipProjection(trx, row.organization_id);
          await reviewProjectedMember(trx, { organizationId: row.organization_id, actorId, membershipId: membership.membershipId }, now, [email]);
        });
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
