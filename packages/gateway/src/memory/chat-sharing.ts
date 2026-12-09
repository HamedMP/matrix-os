import { sql, type Kysely, type Transaction } from "kysely";
import type { MemoryOwner } from "./repository.js";

type Executor = Kysely<unknown> | Transaction<unknown>;

const tableExists = async (executor: Executor, table: "collaboration_scopes" | "memory_items") =>
  (await sql<{ present: boolean }>`SELECT to_regclass(${table}::text) IS NOT NULL AS present`.execute(executor)).rows[0]?.present === true;

/** Run states in which a run can still write into its chat's transcript. */
const LIVE_RUN = sql`('accepted', 'running', 'waiting_for_approval', 'waiting_for_input')`;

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
 * Who reads memory for a chat: a canonical run (prompt at dispatch, or a chat grant's `memory_recall`), or a Core
 * grant bound to a chat, which names no canonical run and so stands for every live run of that chat.
 */
export type ChatMemoryReader = { chatId: string; runId?: string } | { runId: string };
export type ChatMemoryReadScope = { chatId: string; projectId: string | null; excludePrivate: boolean };

/**
 * Reads owner memory for a chat run under the lock publication takes, so the read and the run's private-memory marker
 * are one atomic step relative to sharing. In one transaction: the chat row FOR SHARE (publication holds it FOR
 * UPDATE), sharing resolved again, the memories selected, and every live run the result reaches marked
 * `received_private_memory` if it holds a private one. Publication then either committed first (the chat reads as
 * shared, so nothing private is selected) or waits and sees the marker. Private memory goes only to a live run of a
 * chat that is not shared; with no such run the read is as if shared. Null when the chat is not the owner's. Callers
 * keep provider and model calls outside: `select` only queries `tx`.
 */
export async function readMemoryForChatRun<T extends { scope: string }>(
  db: Kysely<unknown>,
  owner: MemoryOwner,
  reader: ChatMemoryReader,
  select: (tx: Transaction<unknown>, chat: ChatMemoryReadScope) => Promise<T[]>,
): Promise<{ chatId: string; projectId: string | null; items: T[] } | null> {
  return db.transaction().execute(async (tx) => {
    const chatOf = "chatId" in reader ? sql`c.id = ${reader.chatId}`
      : sql`c.id = (SELECT r.chat_id FROM chat_runs r WHERE r.id = ${reader.runId})`;
    const row = await sql<{ id: string; collaboration: unknown; project_id: string | null }>`SELECT c.id, c.collaboration, c.project_id
      FROM chats c WHERE ${chatOf} AND c.owner_type = ${owner.type} AND c.owner_id = ${owner.ownerId}
      FOR SHARE OF c`.execute(tx);
    const chat = row.rows[0];
    if (!chat) return null;
    const runs = reader.runId === undefined ? sql`` : sql`AND id = ${reader.runId}`;
    const shared = chat.collaboration !== null || await chatSharedThroughScope(tx, owner, chat.id);
    const live = !shared && (await sql`SELECT 1 FROM chat_runs WHERE chat_id = ${chat.id} AND status IN ${LIVE_RUN} ${runs}
      LIMIT 1`.execute(tx)).rows.length > 0;
    let items = await select(tx, { chatId: chat.id, projectId: chat.project_id, excludePrivate: !live });
    if (items.some((item) => item.scope === "private")) {
      // Admission takes the chat lock FOR UPDATE, so the live runs cannot change under this FOR SHARE; a run that
      // finished meanwhile is not marked and gets nothing private.
      const marked = await sql`UPDATE chat_runs SET received_private_memory = true
        WHERE chat_id = ${chat.id} AND status IN ${LIVE_RUN} ${runs} RETURNING id`.execute(tx);
      if (marked.rows.length === 0) items = items.filter((item) => item.scope !== "private");
    }
    return { chatId: chat.id, projectId: chat.project_id, items };
  });
}

/**
 * A run that resumes a native provider session (Claude/Codex/... resume) holds whatever that session was given, even
 * if it reads no private memory itself. The session's provenance is the marker of the run whose checkpoint it
 * resumes, so the receiving run inherits it, and a run resumed from that one inherits it in turn. Call it inside the
 * transaction that admits or claims `runId`, under the chat row lock that publication takes FOR UPDATE: publication
 * then either committed first (the checkpoint is invalidated and this returns false, so the caller must not resume
 * it) or sees the receiving run's marker. With no `sourceRunId` (a synthetic checkpoint) the session counts as
 * private when any run of the chat received private memory.
 */
export async function inheritResumedSessionPrivacy(
  executor: Executor,
  input: { chatId: string; runId: string; sourceRunId?: string },
): Promise<boolean> {
  const source = input.sourceRunId === undefined
    ? await sql<{ private: boolean }>`SELECT EXISTS (SELECT 1 FROM chat_runs WHERE chat_id = ${input.chatId}
        AND received_private_memory) AS private`.execute(executor)
    : await sql<{ private: boolean }>`SELECT r.received_private_memory AS private FROM chat_run_adapter_state s
        JOIN chat_runs r ON r.id = s.run_id
        WHERE s.run_id = ${input.sourceRunId} AND r.chat_id = ${input.chatId} AND s.invalidated_at IS NULL`.execute(executor);
  const row = source.rows[0];
  if (!row) return false;
  if (row.private) {
    await sql`UPDATE chat_runs SET received_private_memory = true
      WHERE id = ${input.runId} AND chat_id = ${input.chatId}`.execute(executor);
  }
  return true;
}

/**
 * Once a chat is shared, no later run may resume a native session that holds the owner's private memory: every
 * checkpoint of a run with the marker is invalidated (as rewind does), so the next run starts a fresh session from
 * the canonical transcript. Call it in the sharing transaction, under the chat row lock.
 */
export async function invalidatePrivateMemorySessions(executor: Executor, chatId: string): Promise<void> {
  if (!await tableExists(executor, "memory_items")) return;
  await sql`UPDATE chat_run_adapter_state SET invalidated_at = now()
    WHERE invalidated_at IS NULL
      AND run_id IN (SELECT id FROM chat_runs WHERE chat_id = ${chatId} AND received_private_memory)`.execute(executor);
}

/**
 * Whether a private chat that is about to be shared has a live run that received the owner's private memories, in
 * its prompt, from `memory_recall`, or in the native session it resumed (`received_private_memory`, set atomically
 * with the read or the resume under this chat's row lock). Takes that lock FOR UPDATE itself, so a read in flight finishes (and marks its run) before the check, and
 * no later read can return private memory once the sharing commits. The marker, not the memory rows, is the
 * authority: forgetting or editing a memory out of Private mid-run does not take back the text the run holds.
 * Queued turns are not counted: they read memory when dispatched, after the chat is shared. Finished runs are not
 * counted either.
 */
export async function chatHasLivePrivateMemoryRun(executor: Executor, owner: MemoryOwner, chatId: string): Promise<boolean> {
  if (!await tableExists(executor, "memory_items")) return false;
  await sql`SELECT 1 FROM chats WHERE id = ${chatId} AND owner_type = ${owner.type} AND owner_id = ${owner.ownerId}
    FOR UPDATE`.execute(executor);
  const live = await sql`SELECT 1 FROM chat_runs
    WHERE chat_id = ${chatId} AND status IN ${LIVE_RUN} AND received_private_memory
    LIMIT 1`.execute(executor);
  return live.rows.length > 0;
}
