import { expect } from "vitest";
import { sql, type QueryExecutorProvider } from "kysely";

/** Row order seen on PostgreSQL 17 after plain sends reused space from older queue rows. */
export const OBSERVED_ROW_ORDER = [1, 6, 2, 7, 3, 8, 4, 5];

/**
 * Store one Chat's queued rows in `order` (by position) and make PostgreSQL visit them that way.
 * PostgreSQL may pick this plan for any small, analyzed table; tests must not depend on its choice.
 */
export async function storeQueueInRowOrder(
  db: QueryExecutorProvider, chatId: string, order: readonly number[] = OBSERVED_ROW_ORDER,
): Promise<void> {
  await sql`CREATE INDEX test_queue_row_order ON chat_queued_turns
    (array_position(ARRAY[${sql.raw(order.join(","))}], position))`.execute(db);
  await sql`CLUSTER chat_queued_turns USING test_queue_row_order`.execute(db);
  await sql`DROP INDEX test_queue_row_order`.execute(db);
  await sql`ANALYZE chat_queued_turns`.execute(db);
  await sql`SET enable_indexscan = off`.execute(db);
  await sql`SET enable_bitmapscan = off`.execute(db);
  const { rows } = await sql<{ position: number }>`SELECT position FROM chat_queued_turns
    WHERE chat_id = ${chatId} AND status = 'queued' ORDER BY ctid`.execute(db);
  // Without this order the test would pass even with the original fault.
  expect(rows.map(row => Number(row.position))).toEqual([...order]);
}
