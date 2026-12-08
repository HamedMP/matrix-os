import { sql, type Kysely, type Transaction } from "kysely";
import type { MemoryOwner } from "./repository.js";

type Executor = Kysely<unknown> | Transaction<unknown>;

const tableExists = async (executor: Executor, table: "collaboration_scopes" | "memory_items") =>
  (await sql<{ present: boolean }>`SELECT to_regclass(${table}::text) IS NOT NULL AS present`.execute(executor)).rows[0]?.present === true;

/**
 * Whether other people can read this chat, for memory privacy. A chat is shared either directly (its own
 * `collaboration` binding) or through its published project, which shares it by an inherited scope and never writes
 * the chat column. Same rule as chat credentials: once a scope has left `private`/`preparing` the transcript has been
 * shared, and archive, transfer or deletion do not make it private again. Collaboration tables are optional at
 * gateway startup; without them only the chat column can share a chat.
 */
export async function chatSharedThroughScope(executor: Executor, owner: MemoryOwner, chatId: string): Promise<boolean> {
  if (!await tableExists(executor, "collaboration_scopes")) return false;
  const scope = await sql`SELECT 1 FROM collaboration_scopes
    WHERE owner_type = ${owner.type} AND owner_id = ${owner.ownerId} AND kind = 'chat' AND resource_id = ${chatId}
      AND lifecycle NOT IN ('private', 'preparing') LIMIT 1`.execute(executor);
  return scope.rows.length > 0;
}

/**
 * Whether a private chat that is about to be shared has a run in flight that may hold the owner's private memories:
 * in its prompt (resolved at dispatch) or from `memory_recall`. Callers hold the chat row lock that admission and
 * retry also take, so no run can start between this check and the commit. Queued turns are not counted: they resolve
 * memory when they are dispatched, after the chat is shared. Forgotten rows count, because the run may have read the
 * memory before it was forgotten. So do rows edited out of Private after the run started: the run may hold the
 * text they had while private.
 */
export async function chatHasLivePrivateMemoryRun(executor: Executor, owner: MemoryOwner, chatId: string): Promise<boolean> {
  if (!await tableExists(executor, "memory_items")) return false;
  const live = await sql`SELECT 1 FROM chat_runs run
    WHERE run.chat_id = ${chatId} AND run.status IN ('accepted', 'running', 'waiting_for_approval', 'waiting_for_input')
      AND EXISTS (SELECT 1 FROM memory_items item
        WHERE item.owner_type = ${owner.type} AND item.owner_id = ${owner.ownerId}
          AND (item.scope = 'private' OR item.left_private_at >= run.created_at))
    LIMIT 1`.execute(executor);
  return live.rows.length > 0;
}
