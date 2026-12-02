import { createHash } from 'node:crypto';
import { lstat, readdir, rm, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { sql, type Kysely } from 'kysely';
import { z } from 'zod/v4';
import { CanonicalChatIdSchema } from '@matrix-os/contracts';
import { googleContextOriginId } from '../runtime/contexts.js';
import type { GoogleProcessingClaim } from '../runtime/envelope.js';
import type { HarnessTranscriptSessions } from './harness-transcript-sessions.js';
import { validateOpaque, type PurgeHandlers, type PurgeOutcome, type RecordGoogleCopy } from './contracts.js';

/** Claude Code native transcripts of a chat that received Gmail data. One copy per chat, recorded
 * before any Gmail data is released, so a session created later in that chat is never unregistered.
 * Its hash names the chat, not content: everything recorded after collection is Gmail-derived.
 * Purge erases every native Claude session the chat's runs recorded, including sessions of a deleted chat. */
const PREFIX = 'ccs_';
const SessionId = z.uuid();
const MAX_PROJECT_DIRS = 10_000;
const MAX_SESSIONS = 1_000;
export const claudeTranscriptEntityRef = (chatId: string) => validateOpaque(`${PREFIX}${CanonicalChatIdSchema.parse(chatId)}`);
export const claudeTranscriptHash = (entityRef: string) => createHash('sha256').update(`matrix-claude-transcript:v1:${entityRef}`).digest('hex');

/** The registry copy for a session that is about to receive Gmail data. Record before release. */
export function claudeTranscriptCopy(input: { chatId: string; claim: GoogleProcessingClaim }): RecordGoogleCopy {
  const entityRef = claudeTranscriptEntityRef(input.chatId);
  const { claim } = input;
  return { ownerId: claim.ownerId, kind: 'session', entityRef, contentHash: claudeTranscriptHash(entityRef),
    origins: [{ connectionId: googleContextOriginId(claim.ownerId, claim.googleAccountId, claim.consentId),
      profileId: claim.profileId, profileRevision: claim.profileRevision, purpose: claim.purposeId }],
    retention: { choice: 'until', deadline: claim.collectionExpiresAt, decisionId: claim.consentId } };
}

async function removeFile(path: string): Promise<boolean> {
  try {
    const stat = await lstat(path);
    if (!stat.isFile()) return false; // Never follow or remove a symlink planted in place of a transcript.
    await unlink(path); return true;
  } catch (error: unknown) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}
async function removeDirectory(path: string): Promise<boolean> {
  try {
    const stat = await lstat(path);
    if (!stat.isDirectory()) return false;
    await rm(path, { recursive: true, force: true }); return true;
  } catch (error: unknown) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}
class TooManyEntries extends Error { constructor() { super('Transcript store too large'); this.name = 'TooManyEntries'; } }
/** Every entry is examined or the purge is not attempted: a partial scan must never report `missing`. */
async function entries(path: string, directoriesOnly: boolean): Promise<string[]> {
  try {
    const listed = await readdir(path, { withFileTypes: true });
    const selected = directoriesOnly ? listed.filter(entry => entry.isDirectory()) : listed;
    if (selected.length > MAX_PROJECT_DIRS) throw new TooManyEntries();
    return selected.map(entry => entry.name);
  } catch (error: unknown) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
}

async function eraseSession(root: string, sessionId: string, signal: AbortSignal): Promise<boolean> {
  let removed = false;
  for (const name of await entries(join(root, 'projects'), true)) {
    if (signal.aborted) throw new TooManyEntries();
    const project = join(root, 'projects', name);
    removed = await removeFile(join(project, `${sessionId}.jsonl`)) || removed;
    removed = await removeDirectory(join(project, sessionId)) || removed;
  }
  removed = await removeDirectory(join(root, 'file-history', sessionId)) || removed;
  for (const entry of await entries(join(root, 'todos'), false)) {
    if (entry.startsWith(`${sessionId}-`) && entry.endsWith('.json')) removed = await removeFile(join(root, 'todos', entry)) || removed;
  }
  return removed;
}

/** Erase every Claude Code native session of one chat: transcripts in every project, subagent
 * transcripts, todos and file history. Session ids come from the chat's stored run state. Idempotent. */
export function createClaudeTranscriptDeletionHandler<DB>(options: { homePath: string; database: Kysely<DB>;
  /** Deletion-safe session record; survives chat deletion. */
  sessions: Pick<HarnessTranscriptSessions, 'list' | 'forget'> }): NonNullable<PurgeHandlers['session']> {
  const root = join(options.homePath, '.claude');
  return async ({ ownerId, entityRef, expectedHash, signal }): Promise<PurgeOutcome> => {
    if (!entityRef.startsWith(PREFIX) || expectedHash !== claudeTranscriptHash(entityRef)) return { status: 'unavailable' };
    const chatId = CanonicalChatIdSchema.safeParse(entityRef.slice(PREFIX.length));
    if (!chatId.success) return { status: 'unavailable' };
    try {
      const rows = (await sql<{ session_id: unknown }>`SELECT DISTINCT s.state->>'sessionId' AS session_id
        FROM chat_run_adapter_state s JOIN chat_runs r ON r.id=s.run_id JOIN chats c ON c.id=r.chat_id
        WHERE r.chat_id=${chatId.data} AND c.owner_type='personal' AND c.owner_id=${ownerId} AND s.driver_kind='claude_code'
        LIMIT ${MAX_SESSIONS + 1}`.execute(options.database)).rows;
      const recorded = await options.sessions.list(ownerId, chatId.data, MAX_SESSIONS + 1);
      if (rows.length > MAX_SESSIONS || recorded.length > MAX_SESSIONS) return { status: 'unavailable' };
      let removed = false;
      for (const value of new Set([...rows.map(row => row.session_id), ...recorded])) {
        const session = SessionId.safeParse(value);
        // A stored id that is not a native session UUID cannot name a file; never guess a path from it.
        if (!session.success) continue;
        removed = await eraseSession(root, session.data.toLowerCase(), signal) || removed;
      }
      await options.sessions.forget(ownerId, chatId.data);
      return { status: removed ? 'deleted' : 'missing' };
    } catch (error: unknown) {
      console.warn('[google-data] Claude transcript purge unavailable', error instanceof Error ? error.name : 'UnknownError');
      return { status: 'unavailable' };
    }
  };
}
