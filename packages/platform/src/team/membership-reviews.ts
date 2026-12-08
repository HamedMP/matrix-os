import { sql, type Kysely } from "kysely";
import type { OrganizationPlatformDatabase } from "../organizations/database.js";
import { PlatformOrganizationRepository } from "../organizations/repository.js";
import { recordOrgAudit } from "./audit.js";
import type { ClerkCleanupUpstream } from "./clerk-cleanups.js";
import type { TeamOrgDatabase } from "./database.js";
import { TeamOrgError } from "./http.js";

type Member = { organizationId: string; actorId: string };
const changed = () => new TeamOrgError("conflict", "Membership review changed or still needs review");

export async function lockMembershipProjection(trx: Kysely<TeamOrgDatabase>, organizationId: string): Promise<void> {
  await trx.selectFrom("organizations").select("organization_id").where("organization_id", "=", organizationId).forUpdate().execute();
}

function reviews(db: Kysely<TeamOrgDatabase>, organizationId: string) {
  return db.selectFrom("organization_clerk_cleanups").where("kind", "=", "remove_membership").where("organization_id", "=", organizationId);
}

export async function membershipIsQuarantined(db: Kysely<TeamOrgDatabase>, { organizationId, actorId }: Member): Promise<boolean> {
  const result = await sql<{ blocked: boolean }>`
    SELECT EXISTS (SELECT 1 FROM organization_memberships
      WHERE organization_id = ${organizationId} AND actor_id = ${actorId} AND quarantined)
      OR EXISTS (SELECT 1 FROM organization_clerk_cleanups
      WHERE organization_id = ${organizationId} AND target_id = ${actorId}
        AND kind = 'remove_membership' AND review_resolution IS NULL) AS blocked
  `.execute(db);
  return result.rows[0]?.blocked === true;
}

/** Call under the projection's org row lock, before any invite or redemption locks. */
export async function queueMembershipReview(trx: Kysely<TeamOrgDatabase>, input: Member & {
  membershipId?: string; inviteId?: string; createdSince?: Date; now: Date; needsReview?: boolean;
}): Promise<void> {
  const repository = new PlatformOrganizationRepository(trx as unknown as Kysely<OrganizationPlatformDatabase>, { now: () => input.now });
  const current = await repository.getMembership(input);
  const observedId = current && current.state !== "removed" ? current.membershipId : null;
  const open = await reviews(trx, input.organizationId).selectAll().where("target_id", "=", input.actorId)
    .where("review_resolution", "is", null).orderBy("cleanup_id", "desc").limit(1).executeTakeFirst();
  if (!open && observedId && (!input.membershipId || input.membershipId === observedId) && await reviews(trx, input.organizationId).select("cleanup_id")
    .where("target_id", "=", input.actorId).where("review_resolution", "=", "kept")
    .where("observed_membership_id", "=", observedId).limit(1).executeTakeFirst()) return;

  if (open) {
    const membershipId = open.membership_id ?? input.membershipId ?? null;
    if (open.observed_membership_id !== observedId || open.membership_id !== membershipId || (open.state === "pending" && input.needsReview)) {
      await trx.updateTable("organization_clerk_cleanups")
        .set({ membership_id: membershipId, observed_membership_id: observedId, review_revision: sql`review_revision + 1`,
          ...(input.needsReview ? { state: "failed" as const } : {}) })
        .where("cleanup_id", "=", open.cleanup_id).where("review_revision", "=", open.review_revision)
        .where("review_resolution", "is", null).execute();
    }
  } else {
    await trx.insertInto("organization_clerk_cleanups").values({
      organization_id: input.organizationId, target_id: input.actorId, kind: "remove_membership",
      membership_id: input.membershipId ?? null, observed_membership_id: observedId, invite_id: input.inviteId ?? null,
      created_since: input.createdSince ?? null, created_at: input.now, updated_at: input.now,
      state: input.needsReview ? "failed" : "pending",
    }).onConflict((conflict) => conflict.doNothing()).execute();
  }
  await repository.setMembershipQuarantine({ ...input, quarantined: true });
}

/** Applies an absence observation only to the same projection row seen before the Clerk call. */
export async function recordMembershipAbsent(repository: PlatformOrganizationRepository, input: Member & {
  observedMembershipId: string | null; observedAt: Date;
}): Promise<void> {
  const current = await repository.getMembership(input);
  if (current && current.state !== "removed") {
    if (current.membershipId !== input.observedMembershipId || current.sourceUpdatedAt > input.observedAt) throw changed();
    await repository.applyMembership({ ...input, membershipId: current.membershipId, role: current.role, state: "removed", sourceUpdatedAt: input.observedAt });
  }
  await repository.setMembershipQuarantine({ ...input, quarantined: false });
}

export class MembershipReviews {
  private readonly now: () => Date;
  constructor(private readonly deps: { db: Kysely<TeamOrgDatabase>; upstream?: ClerkCleanupUpstream; now?: () => Date }) {
    this.now = deps.now ?? (() => new Date());
  }

  async list(input: Member, limit: number, cursor?: string) {
    const { organizationId } = input;
    let query = reviews(this.deps.db, organizationId).select(["cleanup_id", "target_id", "review_revision", "invite_id", "created_at"])
      .where("state", "=", "failed").where("review_resolution", "is", null)
      .where((eb) => eb.exists(eb.selectFrom("organization_memberships").select("actor_id")
        .where("organization_id", "=", organizationId).where("actor_id", "=", input.actorId)
        .where("state", "=", "active").where("role", "=", "org:admin").where("quarantined", "=", false)))
      .where((eb) => eb.not(eb.exists(eb.selectFrom("organization_clerk_cleanups as newer").select("cleanup_id")
        .where("newer.organization_id", "=", organizationId).whereRef("newer.target_id", "=", "organization_clerk_cleanups.target_id")
        .where("newer.kind", "=", "remove_membership").where("newer.review_resolution", "is", null)
        .whereRef("newer.cleanup_id", ">", "organization_clerk_cleanups.cleanup_id"))))
      .orderBy("cleanup_id").limit(limit + 1);
    if (cursor) query = query.where("cleanup_id", ">", cursor);
    const rows = await query.execute();
    const page = rows.slice(0, limit);
    return {
      reviews: page.map((row) => ({
        id: String(row.cleanup_id), actorId: row.target_id, inviteId: row.invite_id,
        revision: row.review_revision, status: "needs_review" as const, createdAt: row.created_at.toISOString(),
      })),
      ...(rows.length > limit ? { nextCursor: String(page[page.length - 1]!.cleanup_id) } : {}),
    };
  }

  async resolve(input: Member & { id: string; action: "keep" | "remove"; revision: number }): Promise<void> {
    const { db, upstream } = this.deps;
    const review = await reviews(db, input.organizationId).selectAll().where("cleanup_id", "=", input.id).executeTakeFirst();
    if (!review) throw new TeamOrgError("not_found", "Membership review not found");
    if (review.review_resolution || review.state !== "failed" || review.review_revision !== input.revision) throw changed();
    const observedAt = this.now();
    const subject = { organizationId: input.organizationId, actorId: review.target_id };
    if (input.action === "remove") {
      if (!upstream?.getMembership) throw new TeamOrgError("unavailable", "Organizations unavailable");
      // Clerk addresses DELETE by user id, so even a matching lookup cannot fence a subsequent
      // deletion to that membership. The review can record removal after Clerk confirms absence.
      if (await upstream.getMembership(subject.organizationId, subject.actorId)) throw changed();
    }
    await db.transaction().execute(async (trx) => {
      await lockMembershipProjection(trx, input.organizationId);
      const repository = new PlatformOrganizationRepository(trx as unknown as Kysely<OrganizationPlatformDatabase>, { now: this.now });
      const admin = await repository.getMembership(input);
      if (admin?.state !== "active" || admin.role !== "org:admin") throw new TeamOrgError("forbidden", "Forbidden");
      const resolution = input.action === "keep" ? "kept" : "removed";
      const resolved = await trx.updateTable("organization_clerk_cleanups")
        .set({ review_resolution: resolution, review_revision: sql`review_revision + 1`, updated_at: this.now() })
        .where("cleanup_id", "=", input.id).where("organization_id", "=", input.organizationId)
        .where("state", "=", "failed").where("review_resolution", "is", null).where("review_revision", "=", input.revision)
        .returning("cleanup_id").executeTakeFirst();
      if (!resolved) throw changed();
      if (input.action === "keep") {
        const member = await repository.getMembership(subject);
        if (member?.state !== "quarantined" || member.membershipId !== review.observed_membership_id) throw changed();
        await repository.setMembershipQuarantine({ ...subject, quarantined: false });
      } else {
        await recordMembershipAbsent(repository, { ...subject, observedAt, observedMembershipId: review.observed_membership_id });
      }
      // Older stacks permitted multiple unresolved rows for one actor after a lookup failed.
      await trx.updateTable("organization_clerk_cleanups")
        .set({ review_resolution: resolution, review_revision: sql`review_revision + 1`, updated_at: this.now() })
        .where("organization_id", "=", input.organizationId).where("target_id", "=", review.target_id)
        .where("kind", "=", "remove_membership").where("review_resolution", "is", null).execute();
      await recordOrgAudit(trx, {
        organizationId: input.organizationId, actorId: input.actorId,
        subjectRef: input.id, action: input.action === "keep" ? "team.membership_review.kept" : "team.membership_review.removed",
        detail: { member: subject.actorId },
      });
    });
  }
}
