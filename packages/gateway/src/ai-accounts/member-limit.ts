import { sql, type Kysely, type Transaction } from "kysely";
import type { HarnessLimitSignal, PoolLimitResetReceipt } from "@matrix-os/contracts/ai-accounts";

export async function bootstrapMemberLimits(tx: Transaction<any>): Promise<void> {
  await sql`ALTER TABLE ai_account_pool_members
    ADD COLUMN IF NOT EXISTS observation_id uuid,
    ADD COLUMN IF NOT EXISTS observed_at timestamptz,
    ADD COLUMN IF NOT EXISTS cooldown_until timestamptz,
    ADD COLUMN IF NOT EXISTS last_reset_at timestamptz`.execute(tx);
  await sql`CREATE TABLE IF NOT EXISTS ai_account_pool_limit_resets (
    member_id uuid NOT NULL, observation_id uuid NOT NULL, owner_id text NOT NULL, harness text NOT NULL,
    observed_at timestamptz NOT NULL, cooldown_until timestamptz, reset_at timestamptz NOT NULL,
    PRIMARY KEY (member_id, observation_id)
  )`.execute(tx);
  await sql`CREATE INDEX IF NOT EXISTS ai_account_pool_limit_resets_by_owner_time
    ON ai_account_pool_limit_resets (owner_id, reset_at)`.execute(tx);
}

/** Runs in the transaction that first accepts the watchdog decision. */
export async function recordMemberLimit(tx: Transaction<any>, id: string, signal: HarnessLimitSignal, acceptedAt: string) {
  // A node clock ahead of the gateway cannot fence out future observations.
  const observed = new Date(Math.min(Date.parse(signal.observedAt), Date.parse(acceptedAt)));
  await sql`UPDATE ai_account_pool_members
    SET observation_id = ${id}, observed_at = ${observed}, cooldown_until = ${signal.resetsAt}
    WHERE id = ${signal.memberId} AND harness = ${signal.harness}
    AND (last_reset_at IS NULL OR last_reset_at < ${observed})
    AND (observed_at IS NULL OR observed_at <= ${observed})
    AND (${signal.resetsAt}::timestamptz IS NULL OR ${signal.resetsAt}::timestamptz > ${acceptedAt}::timestamptz)`.execute(tx);
}

type ResetResult = PoolLimitResetReceipt | "not_found" | "observation_changed" | "rate_limited";

/** One reset/member and six/owner in any minute, shared across gateway processes. */
export function resetMemberLimit(db: Kysely<any>, ownerId: string, memberId: string, observationId: string): Promise<ResetResult> {
  return db.transaction().execute(async (tx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtext('ai_account_pool_limit_resets'), hashtext(${ownerId}))`.execute(tx);
    const member = await tx.selectFrom("ai_account_pool_members").selectAll().where("id", "=", memberId).forUpdate().executeTakeFirst();
    if (!member) return "not_found";
    const previous = await tx.selectFrom("ai_account_pool_limit_resets").select("reset_at")
      .where("member_id", "=", memberId).where("observation_id", "=", observationId).where("owner_id", "=", ownerId).executeTakeFirst();
    if (previous) return { memberId, observationId, resetAt: new Date(previous.reset_at).toISOString() };
    const { rows: [clock] } = await sql<{ at: Date }>`SELECT clock_timestamp() AS at`.execute(tx);
    const at = new Date(clock!.at);
    if (member.observation_id !== observationId || (member.cooldown_until && new Date(member.cooldown_until) <= at)) return "observation_changed";
    const recent = await tx.selectFrom("ai_account_pool_limit_resets").select("member_id")
      .where("owner_id", "=", ownerId).where("reset_at", ">", new Date(at.getTime() - 60_000)).limit(6).execute();
    if (recent.length >= 6 || recent.some((row) => row.member_id === memberId)) return "rate_limited";
    await tx.insertInto("ai_account_pool_limit_resets").values({
      owner_id: ownerId, harness: member.harness, member_id: memberId, observation_id: observationId,
      observed_at: member.observed_at, cooldown_until: member.cooldown_until, reset_at: at,
    }).execute();
    await tx.updateTable("ai_account_pool_members").set({
      observation_id: null, cooldown_until: null, observed_at: null, last_reset_at: at,
    }).where("id", "=", memberId).execute();
    return { memberId, observationId, resetAt: at.toISOString() };
  });
}
