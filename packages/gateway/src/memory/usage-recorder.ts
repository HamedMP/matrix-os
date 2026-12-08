import { sql, type Kysely } from "kysely";
import { boundedOperation } from "../bounded-operation.js";

const MAX_PENDING_USAGES = 1_000;
const USAGE_BATCH_SIZE = 100;
const USAGES_PER_MEMORY = 50;
const SHUTDOWN_DRAIN_MS = 5_000;

interface Usage {
  memory_id: string;
  consumer_id: string;
  used_at: string;
}

/** One background writer keeps dispatch off the write path and bounds pending work during DB stalls. */
export function createMemoryUsageRecorder(db: Kysely<unknown>) {
  const pending: Usage[] = [];
  const shutdown = new AbortController();
  let worker: Promise<void> | undefined;
  let closing: Promise<void> | undefined;

  async function drain(): Promise<void> {
    try {
      while (pending.length && !shutdown.signal.aborted) {
        const batch = pending.splice(0, USAGE_BATCH_SIZE);
        try {
          await writeBatch(db, batch, shutdown.signal);
        } catch (error: unknown) {
          console.warn("[memory] Usage batch failed:", error instanceof Error ? error.name : "UnknownError");
        }
      }
    } finally {
      worker = undefined;
    }
  }

  return {
    enqueue(memoryIds: readonly string[], chatId: string): void {
      if (closing || !memoryIds.length) return;
      const dropped = pending.length + memoryIds.length - MAX_PENDING_USAGES;
      if (dropped > 0) {
        pending.splice(0, dropped);
        console.warn("[memory] Usage queue dropped oldest entries:", dropped);
      }
      const usedAt = new Date().toISOString();
      for (const id of memoryIds.slice(-MAX_PENDING_USAGES)) {
        pending.push({ memory_id: id, consumer_id: chatId, used_at: usedAt });
      }
      worker ??= Promise.resolve().then(drain);
    },
    close(): Promise<void> {
      closing ??= boundedOperation(async () => { await worker; }, SHUTDOWN_DRAIN_MS).catch((error: unknown) => {
        shutdown.abort();
        const dropped = pending.length;
        pending.length = 0;
        console.warn("[memory] Usage queue drain timed out:", error instanceof Error ? error.name : "UnknownError", dropped);
      });
      return closing;
    },
  };
}

async function writeBatch(db: Kysely<unknown>, usages: readonly Usage[], signal: AbortSignal): Promise<void> {
  const rows = sql`jsonb_to_recordset(${JSON.stringify(usages)}::jsonb) AS usage(memory_id text, consumer_id text, used_at timestamptz)`;
  await db.transaction().execute(async (tx) => {
    signal.throwIfAborted();
    await sql`SET LOCAL statement_timeout = '1s'`.execute(tx);
    // Acquire the same parent lock before upsert, counting and eviction, in a stable order across writers.
    const locked = await sql<{ id: string }>`SELECT id FROM memory_items
      WHERE state = 'active' AND id IN (SELECT memory_id FROM ${rows}) ORDER BY id FOR UPDATE`.execute(tx);
    if (!locked.rows.length) return;
    signal.throwIfAborted();
    const ids = sql.join(locked.rows.map((row) => row.id));
    await sql`INSERT INTO memory_usages (memory_id, consumer_kind, consumer_id, last_used_at)
      SELECT memory_id, 'chat', consumer_id, max(used_at) FROM ${rows} WHERE memory_id IN (${ids}) GROUP BY memory_id, consumer_id
      ON CONFLICT (memory_id, consumer_kind, consumer_id)
      DO UPDATE SET last_used_at = greatest(memory_usages.last_used_at, excluded.last_used_at)`.execute(tx);
    await sql`UPDATE memory_items item SET use_count = item.use_count + totals.uses,
        last_used_at = greatest(item.last_used_at, totals.last_used_at)
      FROM (SELECT memory_id, count(*) AS uses, max(used_at) AS last_used_at FROM ${rows} GROUP BY memory_id) totals
      WHERE item.id = totals.memory_id AND item.id IN (${ids})`.execute(tx);
    await sql`DELETE FROM memory_usages usage USING (
      SELECT memory_id, consumer_kind, consumer_id,
        row_number() OVER (PARTITION BY memory_id ORDER BY last_used_at DESC, consumer_kind, consumer_id) AS rank
      FROM memory_usages WHERE memory_id IN (${ids})
    ) ordered WHERE usage.memory_id = ordered.memory_id AND usage.consumer_kind = ordered.consumer_kind
      AND usage.consumer_id = ordered.consumer_id AND ordered.rank > ${USAGES_PER_MEMORY}`.execute(tx);
    signal.throwIfAborted();
  });
}
