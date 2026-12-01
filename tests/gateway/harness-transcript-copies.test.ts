import { mkdir, mkdtemp, readFile, rm, symlink, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { claudeTranscriptCopy, claudeTranscriptEntityRef, claudeTranscriptHash, createClaudeTranscriptDeletionHandler }
  from '../../packages/gateway/src/google-data/provenance/harness-transcript-copies.js';
import { copySchema } from '../../packages/gateway/src/google-data/provenance/contracts.js';
import { googleContextOriginId } from '../../packages/gateway/src/google-data/runtime/contexts.js';
import { createOwnerChatHistoryRepository } from '../../packages/gateway/src/startup/chat-history.js';
import { createAuthorityFixture } from './google-data/fixture-db.js';
import { createHarnessTranscriptSessions } from '../../packages/gateway/src/google-data/provenance/harness-transcript-sessions.js';

const sessionId = '823e4567-e89b-42d3-a456-426614174000';
const otherSession = '923e4567-e89b-42d3-a456-426614174000';
const chatId = 'chat_one';
const owner = { type: 'personal' as const, ownerId: 'user_owner' };
const claim = { ownerId: 'user_owner', googleAccountId: '123e4567-e89b-42d3-a456-426614174000', runId: 'run_one', runtimeHandle: `runtime_${'b'.repeat(32)}`,
  executionGeneration: '1', profileId: '623e4567-e89b-42d3-a456-426614174000', profileRevision: 2, consentId: '723e4567-e89b-42d3-a456-426614174000',
  consentRevision: 1, purposeId: 'mail-assistance', routeDigest: 'c'.repeat(64), policyExpiresAt: '2099-01-01T00:00:00.000Z', collectionExpiresAt: '2099-01-01T00:00:00.000Z' };
const roots: string[] = [];
let db: Awaited<ReturnType<typeof createAuthorityFixture>>['db'] | undefined;
const exists = (path: string) => access(path).then(() => true, () => false);
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); await db?.destroy(); db = undefined; });
async function home() {
  const root = await mkdtemp(join(tmpdir(), 'claude-transcript-')); roots.push(root);
  for (const project of ['-home-matrix-home', '-home-matrix-home-projects-app']) {
    await mkdir(join(root, '.claude/projects', project, sessionId), { recursive: true });
    await writeFile(join(root, '.claude/projects', project, `${sessionId}.jsonl`), '{"gmail":"synthetic"}\n');
    await writeFile(join(root, '.claude/projects', project, sessionId, 'subagent.jsonl'), 'x');
    await writeFile(join(root, '.claude/projects', project, `${otherSession}.jsonl`), 'keep');
  }
  await mkdir(join(root, '.claude/todos'), { recursive: true });
  await writeFile(join(root, '.claude/todos', `${sessionId}-agent-${sessionId}.json`), '[]');
  await writeFile(join(root, '.claude/todos', `${otherSession}-agent.json`), '[]');
  await mkdir(join(root, '.claude/file-history', sessionId), { recursive: true });
  await writeFile(join(root, '.claude/file-history', sessionId, 'edit@v1'), 'synthetic');
  return root;
}
/** A chat with one Claude run whose stored adapter state names `sessions`. */
async function chatDatabase(sessions: unknown[] = [sessionId]) {
  ({ db } = await createAuthorityFixture());
  const history = createOwnerChatHistoryRepository(db.sql);
  await history.bootstrap();
  const repository = history.repository;
  const created = await repository.create(owner, { id: chatId, clientRequestId: 'req_create_one', title: 'Synthetic' });
  const at = new Date().toISOString();
  for (const [index, session] of sessions.entries()) {
    const message = { id: `msg_user_${index}`, chatId, seq: index + 1, role: 'user' as const, state: 'committed' as const,
      purpose: 'ai_request' as const, turnId: `cturn_${index}`, parts: [{ type: 'text' as const, text: 'hi' }], createdAt: at };
    const turn = { id: `cturn_${index}`, chatId, clientRequestId: `req_turn_${index}`, baseMessageSeq: index,
      inputMessageId: message.id, status: 'accepted' as const, createdAt: at, updatedAt: at };
    const run = { id: `run_${index}`, chatId, turnId: turn.id, attempt: 1, driverKind: 'claude_code' as const,
      instanceId: 'claude_code_default', selection: { instanceId: 'claude_code_default', model: 'claude-opus-4-5' },
      interactionMode: 'default' as const, permissionMode: 'supervised' as const, status: 'accepted' as const, historyBoundarySeq: index,
      capabilitySnapshot: { revision: 'catalog_1', rootChat: true, attachments: ['file' as const], resources: ['file' as const],
        tools: ['read'], approvals: true, userInput: true, resume: true, cancellation: true, steering: 'same_run' as const,
        worktrees: 'optional' as const, interactionModes: ['default' as const], permissionModes: ['supervised' as const] }, createdAt: at, updatedAt: at };
    const chat = await repository.get(owner, chatId);
    await repository.admitTurn(owner, { chatId, baseRevision: index === 0 ? created.chat.revision : chat!.chat.revision, message, turn, run });
    const state = JSON.stringify({ sessionId: session });
    await sql`INSERT INTO chat_run_adapter_state(run_id,driver_kind,instance_id,schema_version,state,byte_count)
      VALUES(${run.id},'claude_code','claude_code_default',1,${state}::jsonb,${state.length})`.execute(repository.kysely);
  }
  const transcriptSessions = createHarnessTranscriptSessions(repository.kysely); await transcriptSessions.migrate();
  return { kysely: repository.kysely, sessions: transcriptSessions };
}
const handler = (root: string, database: { kysely: never; sessions: ReturnType<typeof createHarnessTranscriptSessions> } | Awaited<ReturnType<typeof chatDatabase>>) =>
  createClaudeTranscriptDeletionHandler({ homePath: root, database: database.kysely, sessions: database.sessions });
const purgeInput = () => { const entityRef = claudeTranscriptEntityRef(chatId);
  return { ownerId: owner.ownerId, entityRef, expectedHash: claudeTranscriptHash(entityRef), signal: new AbortController().signal }; };

describe('Claude Code transcript Gmail copies', () => {
  it('still erases the transcript after its chat was deleted (review: cascade removed run state)', async () => {
    const root = await home(); const database = await chatDatabase();
    await database.sessions.record({ ownerId: owner.ownerId, chatId, sessionId });
    await sql`DELETE FROM chats WHERE id=${chatId}`.execute(database.kysely);
    expect((await sql`SELECT 1 FROM chat_run_adapter_state`.execute(database.kysely)).rows).toHaveLength(0);
    expect(await handler(root, database)(purgeInput())).toEqual({ status: 'deleted' });
    expect(await exists(join(root, '.claude/projects/-home-matrix-home', `${sessionId}.jsonl`))).toBe(false);
    expect(await database.sessions.list(owner.ownerId, chatId, 10)).toEqual([]);
  });
  it('bounds and deduplicates the deletion-safe session record', async () => {
    const database = await chatDatabase();
    await database.sessions.record({ ownerId: owner.ownerId, chatId, sessionId });
    await database.sessions.record({ ownerId: owner.ownerId, chatId, sessionId: sessionId.toUpperCase() });
    expect(await database.sessions.list(owner.ownerId, chatId, 10)).toEqual([sessionId]);
    await expect(database.sessions.record({ ownerId: owner.ownerId, chatId, sessionId: '../x' })).rejects.toThrow();
  });

  it('names the chat and carries the claim origin and retention deadline', () => {
    const copy = claudeTranscriptCopy({ chatId, claim });
    expect(copySchema.parse(copy)).toEqual(copy);
    expect(copy).toEqual({ ownerId: 'user_owner', kind: 'session', entityRef: 'ccs_chat_one', contentHash: claudeTranscriptHash('ccs_chat_one'),
      origins: [{ connectionId: googleContextOriginId('user_owner', claim.googleAccountId, claim.consentId), profileId: claim.profileId, profileRevision: 2, purpose: 'mail-assistance' }],
      retention: { choice: 'until', deadline: claim.collectionExpiresAt, decisionId: claim.consentId } });
    expect(() => claudeTranscriptEntityRef('../chat')).toThrow();
    expect(() => claudeTranscriptEntityRef(`chat_${'a'.repeat(160)}`)).toThrow();
  });

  it('erases every native session the chat recorded, in every project, and leaves other sessions alone', async () => {
    const root = await home(); const purge = handler(root, await chatDatabase());
    expect(await purge(purgeInput())).toEqual({ status: 'deleted' });
    for (const project of ['-home-matrix-home', '-home-matrix-home-projects-app']) {
      expect(await exists(join(root, '.claude/projects', project, `${sessionId}.jsonl`))).toBe(false);
      expect(await exists(join(root, '.claude/projects', project, sessionId))).toBe(false);
      expect(await readFile(join(root, '.claude/projects', project, `${otherSession}.jsonl`), 'utf8')).toBe('keep');
    }
    expect(await exists(join(root, '.claude/file-history', sessionId))).toBe(false);
    expect(await exists(join(root, '.claude/todos', `${sessionId}-agent-${sessionId}.json`))).toBe(false);
    expect(await exists(join(root, '.claude/todos', `${otherSession}-agent.json`))).toBe(true);
    expect(await purge(purgeInput())).toEqual({ status: 'missing' });
  });

  it('ignores stored session ids that cannot name a native transcript', async () => {
    const root = await home(); const purge = handler(root, await chatDatabase(['../../etc']));
    expect(await purge(purgeInput())).toEqual({ status: 'missing' });
    expect(await exists(join(root, '.claude/projects/-home-matrix-home', `${sessionId}.jsonl`))).toBe(true);
  });

  it('never follows a symlink planted in place of a transcript', async () => {
    const root = await home(); const outside = await mkdtemp(join(tmpdir(), 'outside-')); roots.push(outside);
    await writeFile(join(outside, 'precious'), 'keep');
    const project = join(root, '.claude/projects/-home-matrix-home');
    await rm(join(project, `${sessionId}.jsonl`)); await symlink(join(outside, 'precious'), join(project, `${sessionId}.jsonl`));
    await rm(join(project, sessionId), { recursive: true }); await symlink(outside, join(project, sessionId));
    await handler(root, await chatDatabase())(purgeInput());
    expect(await readFile(join(outside, 'precious'), 'utf8')).toBe('keep');
  });

  it('refuses foreign refs, mismatched hashes and another owner', async () => {
    const root = await home(); const purge = handler(root, await chatDatabase());
    expect(await purge({ ...purgeInput(), expectedHash: 'f'.repeat(64) })).toEqual({ status: 'unavailable' });
    expect(await purge({ ...purgeInput(), entityRef: 'mpi_chat_chat_one', expectedHash: claudeTranscriptHash('mpi_chat_chat_one') })).toEqual({ status: 'unavailable' });
    expect(await purge({ ...purgeInput(), ownerId: 'user_other' })).toEqual({ status: 'missing' });
    expect(await exists(join(root, '.claude/projects/-home-matrix-home', `${sessionId}.jsonl`))).toBe(true);
  });

  it('reports unavailable when the project store is larger than the scan bound', async () => {
    const root = await home();
    await Promise.all(Array.from({ length: 10_001 }, (_, index) => mkdir(join(root, '.claude/projects', `p${index}`), { recursive: true })));
    expect(await handler(root, await chatDatabase())(purgeInput())).toEqual({ status: 'unavailable' });
  }, 60_000);
});
