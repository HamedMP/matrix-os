import { sql, type Kysely } from "kysely";
import type { ChatDatabase } from "../chat/database.js";
import { findChatForAgentThread } from "../chat/agent-thread-chat-routes.js";
import { ROUTINE_DIRECT_CHAT_ID_PATTERN } from "../bots/routine-direct-chat-identity.js";

/** The first thread event precedes state.updated; its server-created turn already names the accepted run. */
export async function isCanonicalNotificationThread(db: Kysely<ChatDatabase>, ownerId: string, threadId: string, requestId?: string): Promise<boolean> {
  if (await findChatForAgentThread(db, ownerId, threadId)) return true;
  if (!requestId) return false;
  return !!await db.selectFrom("chat_runs as run").innerJoin("chats as chat", "chat.id", "run.chat_id").select("run.id")
    .where("chat.owner_type", "=", "personal").where("chat.owner_id", "=", ownerId)
    .where(sql<string>`'req_' || substring(run.id from 5)`, "=", requestId).limit(1).executeTakeFirst();
}

type LegacyThreadOwner = { type: "standalone" | "inactive" }
  | { type: "canonical"; chatId: string; runId: string };

/** A fallback must reserve the same owner/run identity as canonical Chat recovery. */
export function resolveLegacyThreadOwner(db: Kysely<ChatDatabase>, ownerId: string,
  threadId: string, requestId: string | undefined): Promise<LegacyThreadOwner> {
  const runId = requestId?.startsWith("req_") ? `run_${requestId.slice(4)}` : null;
  return db.transaction().execute(async trx => {
    await sql`SET LOCAL statement_timeout = '5s'`.execute(trx);
    const { rows } = await sql<{
      chat_id: string; run_id: string; thread_id: string | null; exact_turn: boolean; active: boolean;
    }>`
      SELECT run.chat_id, run.id AS run_id, adapter.state->>'conversationId' AS thread_id,
        COALESCE(run.id = ${runId}, false) AS exact_turn,
        (chat.lifecycle='active' AND chat.id !~ ${ROUTINE_DIRECT_CHAT_ID_PATTERN.source}
          AND run.status IN ('accepted','running','waiting_for_approval','waiting_for_input')) AS active
      FROM chat_runs run JOIN chats chat ON chat.id=run.chat_id
      LEFT JOIN chat_run_adapter_state adapter ON adapter.run_id=run.id
      WHERE chat.owner_type='personal' AND chat.owner_id=${ownerId}
        AND run.driver_kind IN ('claude_code','codex','opencode','pi','antigravity')
        AND (run.id=${runId} OR adapter.state->>'conversationId'=${threadId})
      ORDER BY exact_turn DESC, active DESC, run.id LIMIT 2
    `.execute(trx);
    const [run, alternative] = rows;
    if (!run) return { type: "standalone" };
    // Prefer the admitted turn before its first checkpoint. Async continuations can
    // use a provider request ID distinct from the Chat run; use its live binding
    // only when the thread has one unambiguous active owner run.
    if (!run.active || (run.exact_turn ? run.thread_id && run.thread_id !== threadId : alternative?.active)) {
      return { type: "inactive" };
    }
    return { type: "canonical", chatId: run.chat_id, runId: run.run_id };
  });
}
