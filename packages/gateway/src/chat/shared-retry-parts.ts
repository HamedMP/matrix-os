import type { Selectable, Transaction } from "kysely";
import type { CanonicalChatQueuedTurn } from "@matrix-os/contracts";
import type { OwnerCollaborationDatabase } from "../collaboration/database.js";
import type { ChatQueuedTurnsTable } from "./database.js";

/** Retry chains longer than this are refused rather than walked further. */
export const MAX_RETRY_CHAIN = 32;

export type SharedQueuedTurnRow = Selectable<ChatQueuedTurnsTable>;

/**
 * Cleans the parts a shared Chat retry copies, inside the retry transaction (ENG-769). The producer (WS-13's Slack
 * receipt sanitizer) reads only through `trx`, under the locks the retry holds. `source` is the request being
 * retried and `root` the first request of its retry chain; both are locked. A throw fails the retry.
 */
export type SharedRetryPartsSanitizer = (input: {
  trx: Transaction<OwnerCollaborationDatabase>;
  owner: { type: "personal" | "organization"; ownerId: string };
  chatId: string;
  scopeId: string;
  source: SharedQueuedTurnRow;
  root: SharedQueuedTurnRow;
  parts: CanonicalChatQueuedTurn["parts"];
}) => Promise<CanonicalChatQueuedTurn["parts"]>;

export type RetryChainResult = { root: SharedQueuedTurnRow } | { error: "unavailable" | "conflict" };

/**
 * The first request of `source`'s retry chain, every hop locked FOR UPDATE. Each parent must exist and stay in the
 * same Chat, scope and requester; otherwise the chain cannot name its root receipt and the retry is unavailable.
 */
export async function lockRetryRoot(trx: Transaction<OwnerCollaborationDatabase>, source: SharedQueuedTurnRow): Promise<RetryChainResult> {
  let current = source;
  for (let hop = 0; current.retry_of_queued_turn_id; hop++) {
    if (hop >= MAX_RETRY_CHAIN) return { error: "conflict" };
    const parent = await trx.selectFrom("chat_queued_turns").selectAll()
      .where("id", "=", current.retry_of_queued_turn_id)
      .forUpdate().executeTakeFirst();
    if (!parent || parent.chat_id !== source.chat_id || parent.collaboration_scope_id !== source.collaboration_scope_id
      || parent.requesting_actor_id !== source.requesting_actor_id) return { error: "unavailable" };
    current = parent;
  }
  return { root: current };
}
