/**
 * Clerk cleanup queue (spec 2789 §11; review #4128 P0-2).
 *
 * Some Matrix changes must also change Clerk: a revoked or replaced email invite
 * must lose its Clerk invitation, and a membership a join created after its
 * invite was revoked must be removed. The work row is written in the same
 * transaction as the Matrix change, and Clerk is called after the commit. A
 * failed call stays `pending` and is retried by the callers and by the sweeper,
 * up to CLERK_CLEANUP_MAX_ATTEMPTS; then it is marked `failed` and logged.
 *
 * Each attempt is claimed with one UPDATE, so no Clerk call runs inside a
 * transaction and two workers never send the same cleanup at the same time.
 */
import { sql, type Kysely } from "kysely";
import type { ClerkCleanupKind, TeamOrgDatabase } from "./database.js";

export const CLERK_CLEANUP_MAX_ATTEMPTS = 20;
/** Longer than one Clerk request (10 s timeout), so a claimed attempt has ended before the next. */
export const CLERK_CLEANUP_LEASE_MS = 15_000;
export const CLERK_CLEANUP_INLINE_LIMIT = 3;

/** A kind whose method is missing stays pending until a client that has it runs. */
export interface ClerkCleanupUpstream {
  revokeInvitation?(organizationId: string, invitationId: string): Promise<void>;
  /** Must treat an already missing membership as success. */
  removeMembership?(organizationId: string, actorId: string): Promise<void>;
}

/** Call inside the transaction that makes the cleanup necessary. One pending row per target. */
export async function enqueueClerkCleanup(db: Kysely<TeamOrgDatabase>, entry: { organizationId: string; kind: ClerkCleanupKind; targetId: string; now: Date }): Promise<void> {
  await db.insertInto("organization_clerk_cleanups")
    .values({ organization_id: entry.organizationId, kind: entry.kind, target_id: entry.targetId, created_at: entry.now, updated_at: entry.now })
    .onConflict((conflict) => conflict.columns(["organization_id", "kind", "target_id"]).where("state", "=", "pending").doNothing())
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
      ...(upstream?.removeMembership ? ["remove_membership" as const] : []),
    ];
    if (!upstream || kinds.length === 0) return result;
    const now = this.now();
    const leaseStart = new Date(now.getTime() - CLERK_CLEANUP_LEASE_MS);
    try {
      let due = this.deps.db.selectFrom("organization_clerk_cleanups").select(["cleanup_id", "organization_id", "kind", "target_id"])
        .where("state", "=", "pending").where("kind", "in", kinds)
        .where((eb) => eb.or([eb("attempts", "=", 0), eb("updated_at", "<=", leaseStart)]))
        .orderBy("attempts").orderBy("updated_at").limit(input.limit ?? (input.organizationId ? CLERK_CLEANUP_INLINE_LIMIT : 50));
      if (input.organizationId) due = due.where("organization_id", "=", input.organizationId);
      for (const row of await due.execute()) {
        const claimed = await this.deps.db.updateTable("organization_clerk_cleanups")
          .set({ attempts: sql`attempts + 1`, updated_at: now })
          .where("cleanup_id", "=", row.cleanup_id).where("state", "=", "pending")
          .where((eb) => eb.or([eb("attempts", "=", 0), eb("updated_at", "<=", leaseStart)]))
          .returning("attempts").executeTakeFirst();
        if (!claimed) continue;
        try {
          if (row.kind === "revoke_invitation") await upstream.revokeInvitation!(row.organization_id, row.target_id);
          else await upstream.removeMembership!(row.organization_id, row.target_id);
        } catch (error: unknown) {
          console.warn("[team] Clerk cleanup failed", row.kind, error instanceof Error ? error.name : "UnknownError");
          if (Number(claimed.attempts) >= CLERK_CLEANUP_MAX_ATTEMPTS) {
            await this.deps.db.updateTable("organization_clerk_cleanups").set({ state: "failed", updated_at: now })
              .where("cleanup_id", "=", row.cleanup_id).where("state", "=", "pending").execute();
            console.error("[team] Clerk cleanup gave up", row.kind);
            result.failed += 1;
          }
          continue;
        }
        await this.deps.db.deleteFrom("organization_clerk_cleanups").where("cleanup_id", "=", row.cleanup_id).execute();
        result.done += 1;
      }
    } catch (error: unknown) {
      console.warn("[team] Clerk cleanup run failed", error instanceof Error ? error.name : "UnknownError");
    }
    return result;
  }
}

/** True while a membership removal for this person is still owed to Clerk. */
export async function membershipRemovalPending(db: Kysely<TeamOrgDatabase>, organizationId: string, actorId: string): Promise<boolean> {
  const row = await db.selectFrom("organization_clerk_cleanups").select("cleanup_id")
    .where("organization_id", "=", organizationId).where("kind", "=", "remove_membership").where("target_id", "=", actorId)
    .where("state", "=", "pending").executeTakeFirst();
  return Boolean(row);
}
