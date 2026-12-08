/** Retries Clerk invitation revokes outside the transaction that requested them. */
import { sql, type Kysely } from "kysely";
import { ClerkUpstreamError } from "../organizations/clerk-resolver.js";
import type { TeamOrgDatabase } from "./database.js";

export const CLERK_CLEANUP_MAX_ATTEMPTS = 20;
export const CLERK_CLEANUP_LEASE_MS = 30_000;

export async function enqueueClerkCleanup(db: Kysely<TeamOrgDatabase>, entry: {
  organizationId: string; targetId: string; now: Date;
}): Promise<void> {
  await db.insertInto("organization_clerk_cleanups")
    .values({ organization_id: entry.organizationId, target_id: entry.targetId, created_at: entry.now, updated_at: entry.now })
    .onConflict((conflict) => conflict.columns(["organization_id", "kind", "target_id"]).where("state", "=", "pending").doNothing())
    .execute();
}

export class ClerkCleanups {
  private readonly now: () => Date;
  constructor(private readonly deps: {
    db: Kysely<TeamOrgDatabase>;
    upstream?: { revokeInvitation(organizationId: string, invitationId: string): Promise<void> };
    now?: () => Date;
  }) {
    this.now = deps.now ?? (() => new Date());
  }

  async run(input: { organizationId?: string; targetId?: string; limit?: number } = {}): Promise<{ done: number; failed: number }> {
    const { db, upstream } = this.deps;
    const result = { done: 0, failed: 0 };
    if (!upstream) return result;
    try {
      let query = db.selectFrom("organization_clerk_cleanups").select("cleanup_id")
        .where("state", "=", "pending")
        .where((eb) => eb.or([eb("attempts", "=", 0), eb("updated_at", "<=", new Date(this.now().getTime() - CLERK_CLEANUP_LEASE_MS))]))
        .orderBy("attempts").orderBy("updated_at").limit(input.limit ?? (input.organizationId ? 3 : 50));
      if (input.organizationId) query = query.where("organization_id", "=", input.organizationId);
      if (input.targetId) query = query.where("target_id", "=", input.targetId);
      for (const row of await query.execute()) {
        const at = this.now();
        const claimed = await db.updateTable("organization_clerk_cleanups").set({ attempts: sql`attempts + 1`, updated_at: at })
          .where("cleanup_id", "=", row.cleanup_id).where("state", "=", "pending")
          .where((eb) => eb.or([eb("attempts", "=", 0), eb("updated_at", "<=", new Date(at.getTime() - CLERK_CLEANUP_LEASE_MS))]))
          .returning(["attempts", "organization_id", "target_id"]).executeTakeFirst();
        if (!claimed) continue;
        try {
          await upstream.revokeInvitation(claimed.organization_id, claimed.target_id);
        } catch (error: unknown) {
          const status = error instanceof ClerkUpstreamError ? error.status : undefined;
          if (status !== 404 && status !== 410) {
            const terminal = Number(claimed.attempts) >= CLERK_CLEANUP_MAX_ATTEMPTS
              || status === 400 || status === 409 || status === 422;
            if (terminal) {
              await db.updateTable("organization_clerk_cleanups").set({ state: "failed", updated_at: this.now() })
                .where("cleanup_id", "=", row.cleanup_id).where("attempts", "=", claimed.attempts).execute();
              result.failed += 1;
            }
            console.warn("[team] Clerk invitation revoke failed", error instanceof Error ? error.name : "UnknownError");
            continue;
          }
        }
        await db.deleteFrom("organization_clerk_cleanups").where("cleanup_id", "=", row.cleanup_id)
          .where("attempts", "=", claimed.attempts).execute();
        result.done += 1;
      }
    } catch (error: unknown) {
      console.warn("[team] Clerk invitation revoke sweep failed", error instanceof Error ? error.name : "UnknownError");
    }
    return result;
  }
}
