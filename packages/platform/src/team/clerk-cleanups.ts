/**
 * Clerk cleanup queue (spec 2789 §11; review #4128 P0-1..P0-3).
 *
 * Some Matrix changes must also change Clerk: a revoked or replaced email invite
 * must lose its Clerk invitation, and a membership a join created must be removed
 * when that join does not stand. The work row is written in the same transaction
 * as the Matrix change, and Clerk is called after the commit. A failed call stays
 * `pending` and is retried by the callers and by the sweeper, up to
 * CLERK_CLEANUP_MAX_ATTEMPTS; then it is marked `failed` and logged.
 *
 * An invitation revoke stays on record until Clerk confirms it. When Clerk answers
 * that the invitation is no longer pending, it may have been accepted, so the row
 * is kept as `failed` (unresolved): the membership webhook reads it and removes a
 * membership that invitation made (`membership-hook.ts`).
 *
 * A membership removal is tied to one Clerk membership, never to "whatever
 * membership the person has now". Either the join learned the id, or (a lost
 * answer) the cleanup identifies the membership Clerk created at or after the
 * join's first claim and stores its id before deleting. A different, older or
 * undated membership is left alone, and so is one a finished join stands on.
 *
 * Each attempt is claimed with one UPDATE at the time its own call begins, and
 * its result is written only if no later claim took the row. No Clerk call runs
 * inside a transaction.
 */
import { sql, type Kysely } from "kysely";
import type { ClerkCleanupKind, TeamOrgDatabase } from "./database.js";

export const CLERK_CLEANUP_MAX_ATTEMPTS = 20;
/** Longer than one cleanup's Clerk calls (10 s timeout each), so a claimed attempt has ended before the next. */
export const CLERK_CLEANUP_LEASE_MS = 30_000;
export const CLERK_CLEANUP_INLINE_LIMIT = 3;

/** Clerk's status for a revoke of an invitation that no longer exists: confirmed gone. */
const INVITATION_GONE: readonly number[] = [404, 410];
/**
 * The invitation exists but is no longer pending: accepted, or already revoked (the request has no
 * body, so these can only be about the invitation). No retry can change it, and it is not a confirmation.
 */
const INVITATION_NOT_PENDING: readonly number[] = [400, 409, 422];

/** A kind whose methods are missing stays pending until a client that has them runs. */
export interface ClerkCleanupUpstream {
  /** A refusal should carry Clerk's HTTP status as `status`. 401, 403, 408, 429 and 5xx are retried. */
  revokeInvitation?(organizationId: string, invitationId: string): Promise<void>;
  /** Must treat an already missing membership as success. */
  removeMembership?(organizationId: string, actorId: string): Promise<void>;
  /** The person's current membership, its Clerk id and when Clerk created it, or null. */
  getMembership?(organizationId: string, actorId: string): Promise<{ membershipId: string; createdAt: Date | null } | null>;
}

type CleanupRow = { cleanup_id: string; organization_id: string; kind: ClerkCleanupKind; target_id: string; membership_id: string | null; created_since: Date | null };

/**
 * Call inside the transaction that makes the cleanup necessary. One pending row per target. A
 * membership removal names the membership (`membershipId`) or, when the join never learned it, the
 * time since which Clerk must have created it (`createdSince`). A known id replaces an unknown one;
 * of two unknown ones the earlier time is kept.
 */
export async function enqueueClerkCleanup(db: Kysely<TeamOrgDatabase>, entry: { organizationId: string; kind: ClerkCleanupKind; targetId: string; membershipId?: string; createdSince?: Date; now: Date }): Promise<void> {
  await db.insertInto("organization_clerk_cleanups")
    .values({
      organization_id: entry.organizationId, kind: entry.kind, target_id: entry.targetId,
      membership_id: entry.membershipId ?? null, created_since: entry.membershipId ? null : entry.createdSince ?? null,
      created_at: entry.now, updated_at: entry.now,
    })
    .onConflict((conflict) => conflict.columns(["organization_id", "kind", "target_id"]).where("state", "=", "pending").doUpdateSet({
      membership_id: sql`COALESCE(EXCLUDED.membership_id, organization_clerk_cleanups.membership_id)`,
      created_since: sql`CASE WHEN COALESCE(EXCLUDED.membership_id, organization_clerk_cleanups.membership_id) IS NOT NULL THEN NULL
        ELSE LEAST(organization_clerk_cleanups.created_since, EXCLUDED.created_since) END`,
    }))
    .execute();
}

export class ClerkCleanups {
  private readonly now: () => Date;
  constructor(private readonly deps: { db: Kysely<TeamOrgDatabase>; upstream?: ClerkCleanupUpstream; now?: () => Date }) {
    this.now = deps.now ?? (() => new Date());
  }

  /**
   * Sends pending cleanups, least-tried first, one claimed attempt each. Never throws: the Matrix
   * change that queued the work has already committed, and the sweeper tries again. With an
   * `organizationId` (a request, right after its commit) only CLERK_CLEANUP_INLINE_LIMIT are sent,
   * so a Clerk outage cannot hold the request for long.
   */
  async run(input: { organizationId?: string; limit?: number } = {}): Promise<{ done: number; failed: number }> {
    const result = { done: 0, failed: 0 };
    const upstream = this.deps.upstream;
    const kinds: ClerkCleanupKind[] = [
      ...(upstream?.revokeInvitation ? ["revoke_invitation" as const] : []),
      ...(upstream?.removeMembership && upstream.getMembership ? ["remove_membership" as const] : []),
    ];
    if (!upstream || kinds.length === 0) return result;
    const db = this.deps.db;
    try {
      const leaseStart = new Date(this.now().getTime() - CLERK_CLEANUP_LEASE_MS);
      let query = db.selectFrom("organization_clerk_cleanups").select(["cleanup_id", "organization_id", "kind", "target_id", "membership_id", "created_since"])
        .where("state", "=", "pending").where("kind", "in", kinds)
        .where((eb) => eb.or([eb("attempts", "=", 0), eb("updated_at", "<=", leaseStart)]))
        .orderBy("attempts").orderBy("updated_at").limit(input.limit ?? (input.organizationId ? CLERK_CLEANUP_INLINE_LIMIT : 50));
      if (input.organizationId) query = query.where("organization_id", "=", input.organizationId);
      for (const row of await query.execute()) {
        // The lease starts when this row's own call begins, not when the run began.
        const at = this.now();
        const claimed = await db.updateTable("organization_clerk_cleanups")
          .set({ attempts: sql`attempts + 1`, updated_at: at })
          .where("cleanup_id", "=", row.cleanup_id).where("state", "=", "pending")
          .where((eb) => eb.or([eb("attempts", "=", 0), eb("updated_at", "<=", new Date(at.getTime() - CLERK_CLEANUP_LEASE_MS))]))
          .returning("attempts").executeTakeFirst();
        if (!claimed) continue;
        // Every write below applies only while this claim is still the row's latest.
        const mine = () => db.updateTable("organization_clerk_cleanups").where("cleanup_id", "=", row.cleanup_id)
          .where("state", "=", "pending").where("attempts", "=", claimed.attempts);
        let outcome: "done" | "unresolved" | "retry";
        try {
          outcome = await this.send(upstream, row, (membershipId) => mine().set({ membership_id: membershipId, created_since: null }).execute());
        } catch (error: unknown) {
          console.warn("[team] Clerk cleanup failed", row.kind, error instanceof Error ? error.name : "UnknownError");
          outcome = Number(claimed.attempts) >= CLERK_CLEANUP_MAX_ATTEMPTS ? "unresolved" : "retry";
        }
        if (outcome === "done") {
          await db.deleteFrom("organization_clerk_cleanups").where("cleanup_id", "=", row.cleanup_id).where("attempts", "=", claimed.attempts).execute();
          result.done += 1;
        } else if (outcome === "unresolved") {
          await mine().set({ state: "failed", updated_at: this.now() }).execute();
          console.error("[team] Clerk cleanup unresolved", row.kind);
          result.failed += 1;
        }
      }
    } catch (error: unknown) {
      console.warn("[team] Clerk cleanup run failed", error instanceof Error ? error.name : "UnknownError");
    }
    return result;
  }

  /** One cleanup's Clerk calls. Throwing means the attempt failed and is retried. */
  private async send(upstream: ClerkCleanupUpstream, row: CleanupRow, identified: (membershipId: string) => Promise<unknown>): Promise<"done" | "unresolved"> {
    if (row.kind === "revoke_invitation") {
      try {
        await upstream.revokeInvitation!(row.organization_id, row.target_id);
      } catch (error: unknown) {
        const status = typeof error === "object" && error !== null ? (error as { status?: unknown }).status : undefined;
        if (typeof status !== "number") throw error;
        if (INVITATION_NOT_PENDING.includes(status)) return "unresolved";
        if (!INVITATION_GONE.includes(status)) throw error;
      }
      return "done";
    }
    const current = await upstream.getMembership!(row.organization_id, row.target_id);
    if (!current) return "done";
    let membershipId = row.membership_id;
    if (!membershipId) {
      // A lost answer: only a membership Clerk dates at or after the join's first claim can be the join's own.
      if (!row.created_since || !current.createdAt || current.createdAt.getTime() < row.created_since.getTime()) return "done";
      membershipId = current.membershipId;
      await identified(membershipId);
    }
    // A different id is a later membership of the same person: not this cleanup's to remove.
    if (current.membershipId !== membershipId) return "done";
    const standsOn = await this.deps.db.selectFrom("organization_invite_redemptions as r")
      .innerJoin("organization_invites as i", "i.invite_id", "r.invite_id").select("r.invite_id")
      .where("i.organization_id", "=", row.organization_id).where("r.actor_id", "=", row.target_id)
      .where("r.state", "=", "joined").where("r.membership_id", "=", membershipId).limit(1).executeTakeFirst();
    if (standsOn) return "done";
    await upstream.removeMembership!(row.organization_id, row.target_id);
    return "done";
  }
}

/** True while a membership removal for this person is still owed to Clerk. */
export async function membershipRemovalPending(db: Kysely<TeamOrgDatabase>, organizationId: string, actorId: string): Promise<boolean> {
  const row = await db.selectFrom("organization_clerk_cleanups").select("cleanup_id")
    .where("organization_id", "=", organizationId).where("kind", "=", "remove_membership").where("target_id", "=", actorId)
    .where("state", "=", "pending").executeTakeFirst();
  return Boolean(row);
}
