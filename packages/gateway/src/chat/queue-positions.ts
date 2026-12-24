import { sql, type Kysely, type RawBuilder, type Transaction } from "kysely";
import type { ChatDatabase } from "./database.js";

/**
 * Move the messages behind a removed queue entry up by one.
 *
 * `idx_chat_queued_turns_position` is checked row by row, so a plain `position - 1`
 * collides whenever PostgreSQL visits a later message first. The index covers only
 * `queued` rows: messages leave it while they move, then return to free positions.
 *
 * The caller holds the Chat row lock and has already taken the removed message out of `queued`.
 */
export async function closeQueueGap(
  executor: Kysely<ChatDatabase> | Transaction<ChatDatabase>,
  input: { chatId: string; removedPosition: number; at: string | RawBuilder<string> },
): Promise<void> {
  // Stopping between the two updates without a rollback would drop waiting messages.
  if (!executor.isTransaction) throw new Error("Queue positions must change inside a transaction");
  const moved = await executor.updateTable("chat_queued_turns").set({
    status: "claimed",
    position: sql<number>`position - 1`,
    updated_at: input.at,
  }).where("chat_id", "=", input.chatId)
    .where("status", "=", "queued")
    .where("position", ">", input.removedPosition)
    .returning("id")
    .execute();
  if (moved.length === 0) return;
  await executor.updateTable("chat_queued_turns").set({ status: "queued" })
    .where("chat_id", "=", input.chatId)
    .where("id", "in", moved.map((row) => row.id))
    .where("status", "=", "claimed")
    .execute();
}
