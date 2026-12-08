import { sql, type Kysely } from "kysely";

/**
 * Spec 2795 R-S11: a finished run's cost in micro-USD from the owner's chat analytics, or null when it
 * was not captured (the spend line then reads "billing…", never "$0.00").
 */
export async function readSlackRunCost(db: Kysely<unknown>, runId: string): Promise<number | null> {
  const present = await sql<{ present: boolean }>`SELECT to_regclass('chat_analytics_generations') IS NOT NULL AS present`.execute(db);
  if (!present.rows[0]?.present) return null;
  const row = await sql<{ cost: string | null; known: string }>`SELECT sum((facts->>'costUsd')::numeric)::text AS cost,
    count(*) FILTER (WHERE facts->>'costUsd' IS NOT NULL)::text AS known FROM chat_analytics_generations WHERE run_id = ${runId}`.execute(db);
  const result = row.rows[0];
  if (!result || Number(result.known) === 0 || result.cost === null) return null;
  return Math.max(0, Math.round(Number(result.cost) * 1_000_000));
}
