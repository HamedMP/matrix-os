import { createHash } from 'node:crypto';
import { lstat, readdir, rm, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod/v4';
import { CanonicalChatIdSchema } from '@matrix-os/contracts';
import { googleContextOriginId } from '../runtime/contexts.js';
import type { GoogleProcessingClaim } from '../runtime/envelope.js';
import { validateOpaque, type PurgeHandlers, type PurgeOutcome, type RecordGoogleCopy } from './contracts.js';

/** Claude Code native session transcripts that received Gmail data. One copy per native
 * session; its hash names the session, not its content, because everything the session
 * records after collection is Gmail-derived. Purge erases the whole native session. */
const PREFIX = 'ccs_';
const SessionId = z.uuid();
const MAX_PROJECT_DIRS = 10_000;
/** Fails closed when a long chat id would exceed the registry's 160-character reference. */
export const claudeTranscriptEntityRef = (chatId: string, sessionId: string) =>
  validateOpaque(`${PREFIX}${CanonicalChatIdSchema.parse(chatId)}_${SessionId.parse(sessionId).toLowerCase()}`);
export const claudeTranscriptHash = (entityRef: string) => createHash('sha256').update(`matrix-claude-transcript:v1:${entityRef}`).digest('hex');

/** The registry copy for a session that is about to receive Gmail data. Record before release. */
export function claudeTranscriptCopy(input: { chatId: string; sessionId: string; claim: GoogleProcessingClaim }): RecordGoogleCopy {
  const entityRef = claudeTranscriptEntityRef(input.chatId, input.sessionId);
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

/** Erase one Claude Code native session: transcript, subagent transcripts, todos and file
 * history, in every project directory. Idempotent; a missing session reports `missing`. */
export function createClaudeTranscriptDeletionHandler(options: { homePath: string }): NonNullable<PurgeHandlers['session']> {
  const root = join(options.homePath, '.claude');
  return async ({ entityRef, expectedHash, signal }): Promise<PurgeOutcome> => {
    if (!entityRef.startsWith(PREFIX) || expectedHash !== claudeTranscriptHash(entityRef)) return { status: 'unavailable' };
    const sessionId = entityRef.slice(-36);
    if (!SessionId.safeParse(sessionId).success || entityRef !== claudeTranscriptEntityRef(entityRef.slice(PREFIX.length, -37), sessionId)) return { status: 'unavailable' };
    try {
      let removed = false;
      for (const name of await entries(join(root, 'projects'), true)) {
        if (signal.aborted) return { status: 'unavailable' };
        const project = join(root, 'projects', name);
        removed = await removeFile(join(project, `${sessionId}.jsonl`)) || removed;
        removed = await removeDirectory(join(project, sessionId)) || removed;
      }
      removed = await removeDirectory(join(root, 'file-history', sessionId)) || removed;
      for (const entry of await entries(join(root, 'todos'), false)) {
        if (entry.startsWith(`${sessionId}-`) && entry.endsWith('.json')) removed = await removeFile(join(root, 'todos', entry)) || removed;
      }
      return { status: removed ? 'deleted' : 'missing' };
    } catch (error: unknown) {
      console.warn('[google-data] Claude transcript purge unavailable', error instanceof Error ? error.name : 'UnknownError');
      return { status: 'unavailable' };
    }
  };
}
