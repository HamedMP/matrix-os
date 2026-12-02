import { sql, type Kysely } from 'kysely';
import { z } from 'zod/v4';
import { CanonicalChatIdSchema } from '@matrix-os/contracts';
import { GoogleProvenanceUnavailable, validateOpaque } from './contracts.js';

const MAX_SESSIONS_PER_OWNER = 10_000;
const SessionId = z.uuid();

/** Claude Code native session ids of chats whose transcripts are Gmail copies. Deliberately not
 * tied to chat rows: deleting a chat must not erase the only record of transcripts purge still has
 * to remove. Rows are removed once purge erased their sessions. Bounded per owner. */
export function createHarnessTranscriptSessions<DB>(database: Kysely<DB>) {
  return {
    async migrate() {
      await sql`CREATE TABLE IF NOT EXISTS google_harness_transcript_sessions (
        owner_id TEXT NOT NULL CHECK(char_length(owner_id) BETWEEN 1 AND 160),
        chat_id TEXT NOT NULL CHECK(char_length(chat_id) BETWEEN 1 AND 160),
        session_id UUID NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY(owner_id, chat_id, session_id))`.execute(database);
    },
    async record(input: { ownerId: string; chatId: string; sessionId: string }) {
      const ownerId = validateOpaque(input.ownerId); const chatId = CanonicalChatIdSchema.parse(input.chatId);
      const sessionId = SessionId.parse(input.sessionId).toLowerCase();
      const inserted = await sql`INSERT INTO google_harness_transcript_sessions(owner_id, chat_id, session_id)
        SELECT ${ownerId}, ${chatId}, ${sessionId}::uuid
        WHERE (SELECT count(*) FROM google_harness_transcript_sessions WHERE owner_id=${ownerId}) < ${MAX_SESSIONS_PER_OWNER}
        ON CONFLICT DO NOTHING RETURNING session_id`.execute(database);
      if (inserted.rows.length) return;
      const existing = await sql`SELECT 1 FROM google_harness_transcript_sessions
        WHERE owner_id=${ownerId} AND chat_id=${chatId} AND session_id=${sessionId}::uuid`.execute(database);
      if (!existing.rows.length) throw new GoogleProvenanceUnavailable();
    },
    async list(ownerId: string, chatId: string, limit: number): Promise<string[]> {
      const rows = (await sql<{ session_id: string }>`SELECT session_id::text FROM google_harness_transcript_sessions
        WHERE owner_id=${ownerId} AND chat_id=${chatId} LIMIT ${limit}`.execute(database)).rows;
      return rows.map(row => row.session_id);
    },
    async forget(ownerId: string, chatId: string) {
      await sql`DELETE FROM google_harness_transcript_sessions WHERE owner_id=${ownerId} AND chat_id=${chatId}`.execute(database);
    },
  };
}
export type HarnessTranscriptSessions = ReturnType<typeof createHarnessTranscriptSessions>;
