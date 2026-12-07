import type { Kysely, Selectable } from "kysely";
import type { MessagingDatabase, MessagingOutgoingRepliesTable } from "./repository.js";

/**
 * Claims an approved (`sending`) reply for delivery, or reports why it cannot go out.
 *
 * The claim is one conditional UPDATE that requires reply permission and row-locks the reply, so it
 * serializes with a revocation, which cancels only unclaimed replies (`dispatch_started_at IS NULL`):
 * a revocation that commits first leaves nothing to claim, and one that commits after the claim
 * leaves the claimed reply to record its real outcome instead of `cancelled` after it was delivered.
 */
export async function claimReplyDispatchRow(
  kysely: Kysely<MessagingDatabase>,
  input: { ownerId: string; replyId: string },
): Promise<{ claimed: boolean; row: Selectable<MessagingOutgoingRepliesTable> | undefined }> {
  return kysely.transaction().execute(async (trx) => {
    const now = new Date().toISOString();
    const unclaimed = trx
      .updateTable("messaging_outgoing_replies")
      .where("owner_id", "=", input.ownerId)
      .where("id", "=", input.replyId)
      .where("status", "=", "sending")
      .where("dispatch_started_at", "is", null);
    const claimed = await unclaimed
      .set({ dispatch_started_at: now, updated_at: now })
      .where(({ exists, selectFrom }) => exists(selectFrom("messaging_permissions")
        .select("messaging_permissions.room_id")
        .whereRef("messaging_permissions.owner_id", "=", "messaging_outgoing_replies.owner_id")
        .whereRef("messaging_permissions.room_id", "=", "messaging_outgoing_replies.room_id")
        .where("messaging_permissions.reply_enabled", "=", true)))
      .returningAll()
      .executeTakeFirst();
    if (claimed) return { claimed: true, row: claimed };
    // Still unclaimed and `sending`: the room no longer allows replies.
    const denied = await unclaimed
      .set({ status: "failed", failure_code: "permission_denied", updated_at: now })
      .returningAll()
      .executeTakeFirst();
    if (denied) return { claimed: false, row: denied };
    const current = await trx
      .selectFrom("messaging_outgoing_replies")
      .selectAll()
      .where("owner_id", "=", input.ownerId)
      .where("id", "=", input.replyId)
      .executeTakeFirst();
    return { claimed: false, row: current };
  });
}
