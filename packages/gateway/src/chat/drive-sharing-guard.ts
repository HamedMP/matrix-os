import { sql, type Kysely, type QueryExecutorProvider } from "kysely";
import type { ChatDatabase } from "./database.js";

function privateSlackChatMaterial(chatId: string) {
  return sql<boolean>`exists (
    select 1 from chats where id = ${chatId} and slack_private_source
  ) or exists (
    -- Automatic Slack turns from older builds retain their reserved request IDs after source/job cleanup.
    select 1 from chat_turns where chat_id = ${chatId} and client_request_id ~ '^req_slack_summary_[a-f0-9]{40}$'
  )`;
}

export async function hasPrivateSlackChatMaterial(db: QueryExecutorProvider, chatId: string): Promise<boolean> {
  const result = await sql<{ present: boolean }>`select ${privateSlackChatMaterial(chatId)} as present`.execute(db);
  return result.rows[0]?.present === true;
}

/** These sources carry personal audience restrictions even after a turn finishes. */
export async function hasAudienceRestrictedChatMaterial(db: QueryExecutorProvider, chatId: string): Promise<boolean> {
    const result = await sql<{
        present: boolean;
    }> `
    select (${privateSlackChatMaterial(chatId)}) or exists (
      select 1 from chat_messages where chat_id = ${chatId}
      and parts @> '[{"type":"resource_reference","resource":{"kind":"organization_drive"}}]'::jsonb
    ) or exists (
      select 1 from chat_runs where chat_id = ${chatId} and (context_snapshot ? 'drives' or context_snapshot ? 'botChatSources')
    ) or exists (
      select 1 from chat_queued_turns where chat_id = ${chatId}
      and (context_snapshot ? 'drives' or (status = 'queued' and context_snapshot ? 'botChatSources')
        or parts @> '[{"type":"resource_reference","resource":{"kind":"organization_drive"}}]'::jsonb)
    ) as present
  `.execute(db);
    return result.rows[0]?.present === true;
}

/** Persist before Slack-derived material can enter the Chat. The caller holds the Chat row lock
 * and has already checked that its current scope is private. */
export async function markPrivateSlackChat(db: QueryExecutorProvider, ownerId: string, chatId: string): Promise<boolean> {
  const result = await sql<{ present: boolean }>`
    with target as (
      select id from chats where id = ${chatId} and owner_type = 'personal' and owner_id = ${ownerId}
        and lifecycle = 'active' and collaboration is null and project_id is null
    ), marked as (
      update chats set slack_private_source = true where id in (select id from target) and not slack_private_source
    )
    select exists (select 1 from target) as present
  `.execute(db);
  return result.rows[0]?.present === true;
}

/** Additive, serialized indexes keep live audience checks bounded as history grows. */
export async function bootstrapCompanyDriveSharingIndexes<Database extends ChatDatabase>(db: Kysely<Database>): Promise<void> {
    try {
        await db.transaction().execute(async (trx) => {
            await sql`SET LOCAL lock_timeout = '5s'`.execute(trx);
            await sql`SET LOCAL statement_timeout = '30s'`.execute(trx);
            await sql`SELECT pg_advisory_xact_lock(hashtext(current_schema()), hashtext('company_drive_sharing_indexes'))`.execute(trx);
            await sql`CREATE INDEX IF NOT EXISTS idx_chat_runs_bot_sources ON chat_runs(chat_id)
              WHERE context_snapshot ? 'botChatSources'`.execute(trx);
            await sql`CREATE INDEX IF NOT EXISTS idx_chat_queue_bot_sources ON chat_queued_turns(chat_id)
              WHERE status = 'queued' AND context_snapshot ? 'botChatSources'`.execute(trx);
            await sql`CREATE INDEX IF NOT EXISTS idx_chat_messages_company_drive ON chat_messages(chat_id)
              WHERE parts @> '[{"type":"resource_reference","resource":{"kind":"organization_drive"}}]'::jsonb`.execute(trx);
            await sql`CREATE INDEX IF NOT EXISTS idx_chat_runs_company_drive ON chat_runs(chat_id)
              WHERE context_snapshot ? 'drives'`.execute(trx);
            await sql`CREATE INDEX IF NOT EXISTS idx_chat_queued_turns_company_drive ON chat_queued_turns(chat_id)
              WHERE context_snapshot ? 'drives'
                OR parts @> '[{"type":"resource_reference","resource":{"kind":"organization_drive"}}]'::jsonb`.execute(trx);
        });
    } catch (error: unknown) {
        const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
        if (code !== "55P03" && code !== "57014") throw error;
        // Only optional index deadlines are deferred. Privacy still executes and fails closed.
        // The transaction has rolled back; the next bootstrap retries the indexes.
        console.warn("[chat/drive-sharing] Optional indexes deferred after database deadline", code);
    }
}
