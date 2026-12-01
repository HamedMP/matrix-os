import { mkdir, mkdtemp, readFile, rm, symlink, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { claudeTranscriptCopy, claudeTranscriptEntityRef, claudeTranscriptHash, createClaudeTranscriptDeletionHandler }
  from '../../packages/gateway/src/google-data/provenance/harness-transcript-copies.js';
import { copySchema } from '../../packages/gateway/src/google-data/provenance/contracts.js';
import { googleContextOriginId } from '../../packages/gateway/src/google-data/runtime/contexts.js';

const sessionId = '823e4567-e89b-42d3-a456-426614174000';
const otherSession = '923e4567-e89b-42d3-a456-426614174000';
const chatId = 'chat_0123456789abcdef';
const claim = { ownerId: 'user_owner', googleAccountId: '123e4567-e89b-42d3-a456-426614174000', runId: 'run_one', runtimeHandle: `runtime_${'b'.repeat(32)}`,
  executionGeneration: '1', profileId: '623e4567-e89b-42d3-a456-426614174000', profileRevision: 2, consentId: '723e4567-e89b-42d3-a456-426614174000',
  consentRevision: 1, purposeId: 'mail-assistance', routeDigest: 'c'.repeat(64), policyExpiresAt: '2099-01-01T00:00:00.000Z', collectionExpiresAt: '2099-01-01T00:00:00.000Z' };
const roots: string[] = [];
const exists = (path: string) => access(path).then(() => true, () => false);
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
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

describe('Claude Code transcript Gmail copies', () => {
  it('names the session and carries the claim origin, account and retention deadline', () => {
    const copy = claudeTranscriptCopy({ chatId, sessionId, claim });
    expect(copySchema.parse(copy)).toEqual(copy);
    expect(copy).toEqual({ ownerId: 'user_owner', kind: 'session', entityRef: `ccs_${chatId}_${sessionId}`,
      contentHash: claudeTranscriptHash(`ccs_${chatId}_${sessionId}`),
      origins: [{ connectionId: googleContextOriginId('user_owner', claim.googleAccountId, claim.consentId), profileId: claim.profileId, profileRevision: 2, purpose: 'mail-assistance' }],
      retention: { choice: 'until', deadline: claim.collectionExpiresAt, decisionId: claim.consentId } });
    expect(() => claudeTranscriptEntityRef('../chat', sessionId)).toThrow();
    expect(() => claudeTranscriptEntityRef(chatId, 'not-a-session')).toThrow();
    expect(() => claudeTranscriptEntityRef(`chat_${'a'.repeat(128)}`, sessionId)).toThrow();
  });

  it('erases the whole native session in every project and leaves other sessions alone', async () => {
    const root = await home(); const purge = createClaudeTranscriptDeletionHandler({ homePath: root });
    const entityRef = claudeTranscriptEntityRef(chatId, sessionId);
    const input = { ownerId: 'user_owner', entityRef, expectedHash: claudeTranscriptHash(entityRef), signal: new AbortController().signal };
    expect(await purge(input)).toEqual({ status: 'deleted' });
    for (const project of ['-home-matrix-home', '-home-matrix-home-projects-app']) {
      expect(await exists(join(root, '.claude/projects', project, `${sessionId}.jsonl`))).toBe(false);
      expect(await exists(join(root, '.claude/projects', project, sessionId))).toBe(false);
      expect(await readFile(join(root, '.claude/projects', project, `${otherSession}.jsonl`), 'utf8')).toBe('keep');
    }
    expect(await exists(join(root, '.claude/file-history', sessionId))).toBe(false);
    expect(await exists(join(root, '.claude/todos', `${sessionId}-agent-${sessionId}.json`))).toBe(false);
    expect(await exists(join(root, '.claude/todos', `${otherSession}-agent.json`))).toBe(true);
    expect(await purge(input)).toEqual({ status: 'missing' });
  });

  it('never follows a symlink planted in place of a transcript', async () => {
    const root = await home(); const outside = await mkdtemp(join(tmpdir(), 'outside-')); roots.push(outside);
    await writeFile(join(outside, 'precious'), 'keep');
    const project = join(root, '.claude/projects/-home-matrix-home');
    await rm(join(project, `${sessionId}.jsonl`)); await symlink(join(outside, 'precious'), join(project, `${sessionId}.jsonl`));
    await rm(join(project, sessionId), { recursive: true }); await symlink(outside, join(project, sessionId));
    const entityRef = claudeTranscriptEntityRef(chatId, sessionId);
    await createClaudeTranscriptDeletionHandler({ homePath: root })({ ownerId: 'user_owner', entityRef, expectedHash: claudeTranscriptHash(entityRef), signal: new AbortController().signal });
    expect(await readFile(join(outside, 'precious'), 'utf8')).toBe('keep');
  });

  it('refuses foreign refs and mismatched hashes', async () => {
    const root = await home(); const purge = createClaudeTranscriptDeletionHandler({ homePath: root });
    const entityRef = claudeTranscriptEntityRef(chatId, sessionId); const signal = new AbortController().signal;
    expect(await purge({ ownerId: 'user_owner', entityRef, expectedHash: 'f'.repeat(64), signal })).toEqual({ status: 'unavailable' });
    expect(await purge({ ownerId: 'user_owner', entityRef: `mpi_chat_${chatId}`, expectedHash: claudeTranscriptHash(`mpi_chat_${chatId}`), signal })).toEqual({ status: 'unavailable' });
    expect(await exists(join(root, '.claude/projects/-home-matrix-home', `${sessionId}.jsonl`))).toBe(true);
  });
});

describe('Claude transcript purge never reports a partial scan as missing', () => {
  it('reports unavailable when the project store is larger than the scan bound', async () => {
    const root = await home();
    await Promise.all(Array.from({ length: 10_001 }, (_, index) => mkdir(join(root, '.claude/projects', `p${index}`), { recursive: true })));
    const entityRef = claudeTranscriptEntityRef(chatId, sessionId);
    expect(await createClaudeTranscriptDeletionHandler({ homePath: root })({ ownerId: 'user_owner', entityRef,
      expectedHash: claudeTranscriptHash(entityRef), signal: new AbortController().signal })).toEqual({ status: 'unavailable' });
  }, 60_000);
});
