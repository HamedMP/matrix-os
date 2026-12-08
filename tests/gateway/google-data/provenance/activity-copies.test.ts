import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'kysely';
import { ChatRepository, type ChatRepositoryOptions } from '../../../../packages/gateway/src/chat/repository.js';
import { createGoogleModelHistoryStore } from '../../../../packages/gateway/src/google-data/runtime/model-history.js';
import { createGoogleContextStore } from '../../../../packages/gateway/src/google-data/runtime/contexts.js';
import { createGoogleProvenanceStore } from '../../../../packages/gateway/src/google-data/provenance/store.js';
import { createGoogleCanonicalMessageWriteHook, canonicalMessageEntityRef } from '../../../../packages/gateway/src/google-data/provenance/canonical-message-writes.js';
import { assistantCredentialOccurrenceId, sealAssistantCredential } from '../../../../packages/gateway/src/chat/assistant-credential-crypto.js';
import { bootstrapCollaborationDatabase } from '../../../../packages/gateway/src/collaboration/database.js';
import { createAuthorityFixture } from '../fixture-db.js';

import { createGoogleActivityCopyAdapter, googleActivityEntityRef } from '../../../../packages/gateway/src/google-data/provenance/activity-copies.js';
const owner = { type: 'personal' as const, ownerId: 'owner_one' };
const key = { chatId: 'chat_one', runId: 'run_one', messageId: 'msg_assistant' };
const account = '10000000-0000-4000-8000-000000000001';
const future = (ms = 86_400_000) => new Date(Date.now() + ms).toISOString();
const delta = (text = 'synthetic mail summary') => ({ ...key, delta: text, createdAt: new Date().toISOString() });
let repository: ChatRepository;
let activityAdapter: ReturnType<typeof createGoogleActivityCopyAdapter>;
let options: ChatRepositoryOptions;
let contexts: ReturnType<typeof createGoogleContextStore>;
let provenance: ReturnType<typeof createGoogleProvenanceStore>;
const finish = (extra = {}) => repository.finishRun(owner, { chatId: key.chatId, runId: key.runId, outcome: 'completed', completedAt: new Date().toISOString(), ...extra });
const attachment = () => ({ ...key, attachment: { id: 'attachment_one', kind: 'file' as const, label: 'summary.txt', path: 'files/summary.txt' }, createdAt: new Date().toISOString() });
const copy = () => provenance.inspect(owner.ownerId, 'derived', canonicalMessageEntityRef(key.messageId));
async function mark(extra: Record<string, unknown> = {}) {
  return contexts.mark({ ownerId: owner.ownerId, chatId: key.chatId, googleAccountId: account,
    consentId: 'consent_one', profileId: 'managed', profileRevision: 1, purposeId: 'assistant',
    expiresAt: future(), retentionDeadline: future(), ...extra });
}
async function admit(repo: ChatRepository, suffix = 'one', subject = owner) {
  const chatId = `chat_${suffix}`;
  const created = await repo.create(subject, { id: chatId, clientRequestId: `req_create_${suffix}`, title: 'Synthetic' });
  const at = new Date().toISOString();
  const message = { id: `msg_user_${suffix}`, chatId, seq: 1, role: 'user' as const, state: 'committed' as const,
    purpose: 'ai_request' as const, turnId: `cturn_${suffix}`, parts: [{ type: 'text' as const, text: 'preserve owner words' }], createdAt: at };
  const turn = { id: `cturn_${suffix}`, chatId, clientRequestId: `req_turn_${suffix}`, baseMessageSeq: 0,
    inputMessageId: message.id, status: 'accepted' as const, createdAt: at, updatedAt: at };
  const run = { id: `run_${suffix}`, chatId, turnId: turn.id, attempt: 1, driverKind: 'codex' as const,
    instanceId: 'codex_default', selection: { instanceId: 'codex_default', model: 'synthetic' },
    interactionMode: 'default' as const, permissionMode: 'supervised' as const, status: 'accepted' as const, historyBoundarySeq: 0,
    capabilitySnapshot: { revision: 'catalog_1', rootChat: true, attachments: ['file' as const], resources: ['file' as const],
      tools: ['read'], approvals: true, userInput: true, resume: true, cancellation: true, steering: 'same_run' as const,
      worktrees: 'optional' as const, interactionModes: ['default' as const], permissionModes: ['supervised' as const] }, createdAt: at, updatedAt: at };
  await repo.admitTurn(subject, { chatId, baseRevision: created.chat.revision, message, turn, run });
}
beforeEach(async () => {
  const { db } = await createAuthorityFixture();
  repository = new ChatRepository(db.sql);
  await repository.bootstrap();
  await bootstrapCollaborationDatabase(repository.kysely as never);
  const history = createGoogleModelHistoryStore(repository.kysely);
  await history.migrate();
  options = { onServerCreatedEmptyChat: (tx, subject, chatId, receipt) => history.recordServerCreatedEmptyChat(tx, subject, chatId, receipt),
    assistantDeltaWrites: createGoogleCanonicalMessageWriteHook() };
  repository = new ChatRepository(repository.kysely, false, undefined, options);
  await admit(repository);
  contexts = createGoogleContextStore(repository.kysely);
  provenance = createGoogleProvenanceStore(repository.kysely);
  await provenance.migrate();
  activityAdapter = createGoogleActivityCopyAdapter(repository.kysely); await activityAdapter.migrate();
  repository = new ChatRepository(repository.kysely, false, undefined, { ...options, activityWrites: activityAdapter });
});

const activity = (id = 'activity_one', summary = 'synthetic mail summary') => ({ id, chatId: key.chatId, runId: key.runId,
  occurredAt: new Date().toISOString(), type: 'agent.activity' as const, activityId: `tool_${id}`, kind: 'command' as const,
  label: 'Synthetic command', status: 'running' as const, summary });
const activityCopy = (id = 'activity_one') => provenance.inspect(owner.ownerId, 'derived', googleActivityEntityRef(id));

describe('registered activity copies', () => {
  it('retains active prompts and keeps accepting activity past a full window', async () => {
    await repository.markRunRunning(owner, { chatId: key.chatId, runId: key.runId, startedAt: new Date().toISOString() });
    await mark();
    const binding = { chatId: key.chatId, runId: key.runId, sessionId: 'term_existing', sessionCreatedAt: new Date().toISOString() };
    expect(await repository.bindTerminalSession(owner, binding)).toBe(true);
    for (let batch = 0; batch < 5; batch++) {
      await repository.appendRunActivities(owner, key.chatId, key.runId, Array.from({ length: batch === 4 ? 99 : 100 }, (_, index) => {
        const n = batch * 100 + index;
        return { ...activity(`activity_${n}`), status: n === 0 ? 'running' as const : 'completed' as const };
      }));
    }
    const events = () => repository.kysely.selectFrom('chat_run_events').select('id').where('run_id', '=', key.runId).orderBy('id').execute();
    const before = await events();
    expect(before).toHaveLength(500);
    expect(await repository.bindTerminalSession(owner, binding)).toBe(false);
    expect(await events()).toEqual(before);
    await repository.appendRunActivities(owner, key.chatId, key.runId, [{ id: 'activity_prompt', chatId: key.chatId, runId: key.runId,
      occurredAt: new Date().toISOString(), type: 'input.requested', requestId: 'request_choice', title: 'Choose next step' }]);
    const rows = await repository.kysely.selectFrom('chat_run_events').select(['id']).where('run_id', '=', key.runId).execute();
    expect(rows).toHaveLength(500); expect(rows.some(row => row.id === 'activity_0')).toBe(true);
    expect(rows.some(row => row.id === 'activity_prompt')).toBe(true); expect(rows.some(row => row.id === 'activity_1')).toBe(false);
    // Registry metadata remains until normal purge can prove missing content; it is not fabricated as erased.
    expect((await activityCopy('activity_1'))?.state).toBe('active');
  }, 60000);

  it.each(['event:tool.finish-1', `a${':'.repeat(127)}`])('registers and exactly resolves punctuated activity %s', async id => {
    await mark(); const input = { ...activity(id), activityId: 'tool_punctuation' };
    await repository.appendRunActivities(owner, key.chatId, key.runId, [input]);
    const copy = (await activityCopy(id))!;
    expect(copy.entityRef).toMatch(/^[A-Za-z0-9_-]{1,160}$/);
    const adapter = createGoogleActivityCopyAdapter(repository.kysely, { quiescence: { async withStoppedRun(target, work) {
      expect(target).toMatchObject({ ownerId: owner.ownerId, chatId: key.chatId, runId: key.runId }); return work();
    } } });
    expect(await adapter.quiesceCopy(owner.ownerId, copy.entityRef)).toEqual({ quiesced: true, missing: false });
    expect(await adapter.delete({ ownerId: 'outsider', entityRef: copy.entityRef, expectedHash: copy.contentHash, signal: new AbortController().signal })).toEqual({ status: 'unavailable' });
    const args = { ownerId: owner.ownerId, entityRef: copy.entityRef, expectedHash: copy.contentHash, signal: new AbortController().signal };
    expect(await adapter.delete(args)).toEqual({ status: 'deleted' }); expect(await adapter.delete(args)).toEqual({ status: 'deleted' });
    expect((await repository.kysely.selectFrom('chat_run_events').select(['id', 'event']).executeTakeFirst())!).toMatchObject({ id, event: { id, type: 'run.status' } });
  });
  it('keeps legacy safe activity references and denies a missing unsafe reference mapping', async () => {
    expect(googleActivityEntityRef('activity_safe-1')).toBe('gae_activity_safe-1');
    await mark(); const id = 'activity:unsafe'; await repository.appendRunActivities(owner, key.chatId, key.runId, [{ ...activity(id), activityId: 'tool_unsafe' }]);
    const copy = (await activityCopy(id))!;
    await sql`UPDATE chat_run_events SET google_activity_entity_ref=NULL WHERE id=${id}`.execute(repository.kysely);
    await repository.kysely.updateTable('chat_runs').set({ status: 'completed' }).where('id', '=', key.runId).execute();
    expect(await activityAdapter.delete({ ownerId: owner.ownerId, entityRef: copy.entityRef, expectedHash: copy.contentHash, signal: new AbortController().signal })).toEqual({ status: 'unavailable' });
  });
  it('refuses forged lookup metadata without redacting or stopping an unrelated activity', async () => {
    await mark(); const ids = ['activity:first', 'activity:second'];
    await repository.appendRunActivities(owner, key.chatId, key.runId, ids.map(id => ({ ...activity(id), activityId: 'tool_map' })));
    const first = (await activityCopy(ids[0]))!; const before = await repository.kysely.selectFrom('chat_run_events').select(['id', 'event']).orderBy('id').execute();
    await sql`UPDATE chat_run_events SET google_activity_entity_ref=NULL WHERE id=${ids[0]}`.execute(repository.kysely);
    await sql`UPDATE chat_run_events SET google_activity_entity_ref=${first.entityRef} WHERE id=${ids[1]}`.execute(repository.kysely);
    const stopped = vi.fn(async (_target, work) => work());
    const adapter = createGoogleActivityCopyAdapter(repository.kysely, { quiescence: { withStoppedRun: stopped } });
    await expect(adapter.quiesceCopy(owner.ownerId, first.entityRef)).rejects.toThrow(); expect(stopped).not.toHaveBeenCalled();
    await expect(adapter.delete({ ownerId: owner.ownerId, entityRef: first.entityRef, expectedHash: first.contentHash, signal: new AbortController().signal })).rejects.toThrow();
    expect(await repository.kysely.selectFrom('chat_run_events').select(['id', 'event']).orderBy('id').execute()).toEqual(before);
  });
  it('never maps an unproven old punctuated activity', async () => {
    const id = 'activity:old'; const input = { ...activity(id), activityId: 'tool_old' };
    await new ChatRepository(repository.kysely).appendRunActivities(owner, key.chatId, key.runId, [input]);
    await mark(); await expect(repository.appendRunActivities(owner, key.chatId, key.runId, [{ ...input, status: 'completed' }])).rejects.toThrow();
    expect((await sql<{ ref: string | null }>`SELECT google_activity_entity_ref AS ref FROM chat_run_events WHERE id=${id}`.execute(repository.kysely)).rows).toEqual([{ ref: null }]);
    expect(await activityCopy(id)).toBeNull();
  });
  it('uses a bounded SQL budget for 500 unchanged registered activities and lets the next owner proceed', async () => {
    const deadline = future();
    const context = await mark({ expiresAt: deadline, retentionDeadline: deadline });
    const events = Array.from({ length: 500 }, (_, index) => ({ ...activity(`activity_${index}`), sequence: index + 1 }));
    await sql`INSERT INTO chat_run_events(id,chat_id,run_id,run_seq,event,occurred_at)
      SELECT v->>'id',${key.chatId},${key.runId},(v->>'sequence')::int,v,(v->>'occurredAt')::timestamptz
      FROM jsonb_array_elements(${JSON.stringify(events)}::jsonb) v`.execute(repository.kysely);
    const canonical = (await sql<{ id: string; payload: string }>`SELECT id,jsonb_build_object('version',1,'ownerId',${owner.ownerId}::text,
      'chatId',chat_id,'runId',run_id,'id',id,'sequence',run_seq,'occurredAt',occurred_at,'event',event)::text AS payload FROM chat_run_events`.execute(repository.kysely)).rows;
    const origins = context.sources.map(source => ({ connectionId: source.originId, profileId: source.profileId, profileRevision: source.profileRevision, purpose: source.purposeId }));
    const records = canonical.map(row => ({ ref: googleActivityEntityRef(row.id), hash: createHash('sha256').update('google-activity-jsonb-v1\0').update(row.payload).digest('hex') }));
    await sql`INSERT INTO google_copy_registry(id,owner_id,kind,entity_ref,content_hash,origins,revision,retention_deadline,retention_decision_id,state)
      SELECT gen_random_uuid(),${owner.ownerId},'derived',r.ref,r.hash,${JSON.stringify(origins)}::jsonb,1,${context.retentionDeadline}::timestamptz,'fixture','active'
      FROM jsonb_to_recordset(${JSON.stringify(records)}::jsonb) r(ref text,hash text)`.execute(repository.kysely);
    let queries = 0;
    const db = repository.kysely.withPlugin({ transformQuery(args) { queries++; return args.node; }, async transformResult(args) { return args.result; } });
    const repo = new ChatRepository(db, false, undefined, { ...options, activityWrites: createGoogleActivityCopyAdapter(db) });
    await repo.appendRunActivities(owner, key.chatId, key.runId, [activity('activity_0')]);
    expect(queries).toBeLessThanOrEqual(80);
    await admit(repository, 'other', { type: 'personal', ownerId: 'owner_other' });
    expect((await repository.get({ type: 'personal', ownerId: 'owner_other' }, 'chat_other'))?.chat.id).toBe('chat_other');
  }, 30000);
  it('runs one bounded receipt cleanup for a full ordinary activity batch', async () => {
    for (let batch=0;batch<5;batch++) await repository.appendRunActivities(owner, key.chatId, key.runId,
      Array.from({ length:100 }, (_,i) => activity(`activity_${batch*100+i}`)));
    await sql`INSERT INTO google_ordinary_copy_receipts(owner_id,chat_id,kind,entity_ref,content_hash,expires_at)
      SELECT ${owner.ownerId},${key.chatId},'derived','expired_'||n,repeat('a',64),clock_timestamp()-interval '1 day'
      FROM generate_series(1,250) n`.execute(repository.kysely);
    await repository.appendRunActivities(owner, key.chatId, key.runId, [{ ...activity('activity_0'), status:'completed' }]);
    expect((await sql`SELECT count(*)::int AS n FROM google_ordinary_copy_receipts WHERE entity_ref LIKE 'expired_%'`.execute(repository.kysely)).rows)
      .toEqual([{ n:150 }]);
  }, 30000);
  it('continues an exact verified ordinary activity after first Gmail collection', async () => {
    const input = activity('activity_first', 'Waiting for Gmail consent');
    await repository.appendRunActivities(owner, key.chatId, key.runId, [input]);
    expect(await activityCopy(input.id)).toBeNull();
    await mark();
    await repository.appendRunActivities(owner, key.chatId, key.runId, [{ ...input, status: 'completed', summary: 'Synthetic Gmail result' }]);
    expect((await activityCopy(input.id))?.state).toBe('active');
  });
  it('keeps activity working in untainted unknown, shared and organization chats', async () => {
    await admit(new ChatRepository(repository.kysely), 'legacy');
    await repository.appendRunActivities(owner, 'chat_legacy', 'run_legacy', [{ ...activity('activity_legacy'), chatId: 'chat_legacy', runId: 'run_legacy' }]);
    await sql`INSERT INTO collaboration_scopes(id,owner_type,owner_id,kind,resource_id,membership_mode,lifecycle,authority_runtime_id)
      VALUES('10000000-0000-4000-8000-000000000097','personal',${owner.ownerId},'chat',${key.chatId},'direct','shared','runtime_test')`.execute(repository.kysely);
    await repository.appendRunActivities(owner, key.chatId, key.runId, [activity('activity_shared')]);
    const organization = { type: 'organization' as const, ownerId: 'org_one' };
    await admit(repository, 'org', organization);
    await repository.appendRunActivities(organization, 'chat_org', 'run_org', [{ ...activity('activity_org'), chatId: 'chat_org', runId: 'run_org' }]);
    expect((await sql`SELECT id FROM chat_run_events ORDER BY id`.execute(repository.kysely)).rows.map(row => (row as { id: string }).id))
      .toEqual(['activity_legacy', 'activity_org', 'activity_shared']);
    expect(await activityCopy('activity_shared')).toBeNull();
  });
  it('still refuses activity in a Google-tainted unknown chat', async () => {
    await admit(new ChatRepository(repository.kysely), 'legacy');
    await contexts.mark({ ownerId: owner.ownerId, chatId: 'chat_legacy', googleAccountId: account, consentId: 'consent_one', profileId: 'managed',
      profileRevision: 1, purposeId: 'assistant', expiresAt: future(), retentionDeadline: future() });
    await expect(repository.appendRunActivities(owner, 'chat_legacy', 'run_legacy', [{ ...activity('activity_legacy'), chatId: 'chat_legacy', runId: 'run_legacy' }])).rejects.toThrow();
    expect((await sql`SELECT id FROM chat_run_events`.execute(repository.kysely)).rows).toEqual([]);
  });
  it('re-issues an expired or missing ordinary activity receipt while the chat is untainted', async () => {
    const live = sql<{ live: boolean }>`SELECT expires_at>clock_timestamp()+interval '29 days' AS live FROM google_ordinary_copy_receipts`;
    const input = activity();
    await repository.appendRunActivities(owner, key.chatId, key.runId, [input]);
    await sql`UPDATE google_ordinary_copy_receipts SET expires_at=clock_timestamp()-interval '1 second'`.execute(repository.kysely);
    await repository.appendRunActivities(owner, key.chatId, key.runId, [{ ...input, status: 'completed' }]);
    expect((await live.execute(repository.kysely)).rows).toEqual([{ live: true }]);
    await sql`DELETE FROM google_ordinary_copy_receipts`.execute(repository.kysely);
    await repository.appendRunActivities(owner, key.chatId, key.runId, [activity('activity_two')]);
    expect((await live.execute(repository.kysely)).rows).toEqual([{ live: true }, { live: true }]);
  });
  it('still refuses an unreceipted activity once its chat is Google-tainted', async () => {
    const input = activity(); await repository.appendRunActivities(owner, key.chatId, key.runId, [input]);
    await sql`DELETE FROM google_ordinary_copy_receipts`.execute(repository.kysely);
    await mark();
    await expect(repository.appendRunActivities(owner, key.chatId, key.runId, [{ ...input, status: 'completed' }])).rejects.toThrow();
    expect(await activityCopy()).toBeNull();
  });
  it('refuses an ordinary activity modified outside the receipt-bearing writer', async () => {
    const input = activity(); await repository.appendRunActivities(owner, key.chatId, key.runId, [input]);
    await sql`UPDATE chat_run_events SET event=jsonb_set(event,'{summary}','"unproven modification"') WHERE id=${input.id}`.execute(repository.kysely);
    await mark();
    await expect(repository.appendRunActivities(owner, key.chatId, key.runId, [{ ...input, status: 'completed' }])).rejects.toThrow();
    expect(await activityCopy()).toBeNull();
  });
  it('registers exact content and re-registers transitions while preserving stable row sequence', async () => {
    await mark(); const input = activity(); await repository.appendRunActivities(owner, key.chatId, key.runId, [input]);
    const before = await activityCopy(); expect(before).toMatchObject({ state: 'active', revision: 1 });
    expect(JSON.stringify(before)).not.toContain(input.summary);
    await sql`UPDATE chat_run_events SET event=event || '{}'::jsonb`.execute(repository.kysely);
    await repository.appendRunActivities(owner, key.chatId, key.runId, [input]); expect(await activityCopy()).toEqual(before);
    await repository.appendRunActivities(owner, key.chatId, key.runId, [{ ...input, status: 'completed', summary: 'finished synthetic mail' }]);
    const after = await activityCopy(); expect(after?.revision).toBe(2); expect(after?.contentHash).not.toBe(before?.contentHash);
    expect((await repository.kysely.selectFrom('chat_run_events').select('run_seq').executeTakeFirst())?.run_seq).toBe(1);
  });
  it('rolls activity and registry back together and denies missing/modified lineage', async () => {
    await mark();
    await expect(repository.withTransaction(async tx => { await tx.appendRunActivities(owner, key.chatId, key.runId, [activity()]); throw new Error('rollback'); })).rejects.toThrow();
    expect(await activityCopy()).toBeNull(); expect(await repository.kysely.selectFrom('chat_run_events').select('id').execute()).toEqual([]);
    await repository.appendRunActivities(owner, key.chatId, key.runId, [activity()]);
    await sql`UPDATE chat_run_events SET event=jsonb_set(event,'{summary}','"modified"')`.execute(repository.kysely);
    await expect(repository.appendRunActivities(owner, key.chatId, key.runId, [{ ...activity(), status: 'completed' }])).rejects.toThrow();
    await provenance.requestPurge(owner.ownerId, (await contexts.inspect(owner.ownerId, key.chatId))!.sources[0]!.originId, 'request');
    expect(await activityAdapter.delete({ ownerId: owner.ownerId, entityRef: googleActivityEntityRef('activity_one'), expectedHash: (await activityCopy())!.contentHash, signal: new AbortController().signal })).toEqual({ status: 'unavailable' });
  });
  it('redacts an inactive run through a real worker, preserves IDs/sequences/owner messages, and is idempotent', async () => {
    const context = await mark(); await repository.appendRunActivities(owner, key.chatId, key.runId, [activity()]); const before = await activityCopy();
    await repository.kysely.updateTable('chat_runs').set({ status: 'completed' }).where('id', '=', key.runId).execute();
    const receipt = await provenance.requestPurge(owner.ownerId, context.sources[0]!.originId, 'request');
    const claim = (await provenance.claimPurge('worker'))!;
    expect(await provenance.executeClaim(claim, { derived: activityAdapter.delete })).toBe('deleted');
    expect(await provenance.status(owner.ownerId, receipt.id)).toMatchObject({ complete: true, deleted: 1 });
    const row = await repository.kysely.selectFrom('chat_run_events').select(['id', 'run_seq', 'event']).executeTakeFirst();
    expect(row).toMatchObject({ id: 'activity_one', run_seq: 1, event: { type: 'run.status', status: 'completed' } });
    expect(JSON.stringify(row)).not.toContain('synthetic mail');
    expect((await repository.kysely.selectFrom('chat_messages').select('parts').where('id', '=', 'msg_user_one').executeTakeFirst())?.parts).toEqual([{ type: 'text', text: 'preserve owner words' }]);
    expect(await activityAdapter.delete({ ownerId: owner.ownerId, entityRef: googleActivityEntityRef('activity_one'), expectedHash: before!.contentHash, signal: new AbortController().signal })).toEqual({ status: 'deleted' });
  });
  // Fault: the state a rewind keeps for an activity rewritten after a reply still holds Google content after redaction.
  it('removes the kept pre-rewrite states of an activity it redacts', async () => {
    await mark(); await repository.appendRunActivities(owner, key.chatId, key.runId, [activity()]);
    await sql`INSERT INTO chat_messages (id, chat_id, seq, role, state, purpose, turn_id, run_id, parts, byte_count, search_text,
        created_at, run_activity_seq)
      VALUES ('msg_reply_one', ${key.chatId}, 2, 'assistant', 'committed', 'assistant', 'cturn_one', ${key.runId},
        '[{"type":"text","text":"reply"}]'::jsonb, 5, 'reply', now(), 1)`.execute(repository.kysely);
    await repository.appendRunActivities(owner, key.chatId, key.runId, [{ ...activity(), status: 'completed', summary: 'finished synthetic mail' }]);
    const kept = () => sql<{ event: unknown }>`SELECT event FROM chat_run_event_versions WHERE event_id = 'activity_one'`.execute(repository.kysely);
    expect(JSON.stringify((await kept()).rows)).toContain('synthetic mail summary');
    await repository.kysely.updateTable('chat_runs').set({ status: 'completed' }).where('id', '=', key.runId).execute();
    const expectedHash = (await activityCopy())!.contentHash;
    expect(await activityAdapter.delete({ ownerId: owner.ownerId, entityRef: googleActivityEntityRef('activity_one'), expectedHash,
      signal: new AbortController().signal })).toEqual({ status: 'deleted' });
    expect((await kept()).rows).toEqual([]);
  });
  it('does not delete a foreign, active, or changed row and honors cancellation', async () => {
    await mark(); await repository.appendRunActivities(owner, key.chatId, key.runId, [activity()]); const before = (await activityCopy())!;
    const args = { ownerId: owner.ownerId, entityRef: before.entityRef, expectedHash: before.contentHash, signal: new AbortController().signal };
    expect(await activityAdapter.delete(args)).toEqual({ status: 'unavailable' });
    expect(await activityAdapter.delete({ ...args, ownerId: 'outsider' })).toEqual({ status: 'missing' });
    await repository.kysely.updateTable('chat_runs').set({ status: 'completed' }).where('id', '=', key.runId).execute();
    await sql`UPDATE chat_run_events SET event=jsonb_set(event,'{summary}','"changed"')`.execute(repository.kysely);
    expect(await activityAdapter.delete(args)).toEqual({ status: 'modified' });
    const controller = new AbortController(); controller.abort();
    await expect(activityAdapter.delete({ ...args, signal: controller.signal })).rejects.toThrow();
  });
});

function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
describe('activity copy lifecycle bounds', () => {
  it('covers terminal binding activity creation through the same pre-content fence', async () => {
    await mark();
    expect(await repository.bindTerminalSession(owner, { chatId: key.chatId, runId: key.runId, sessionId: 'term_synthetic', sessionCreatedAt: new Date().toISOString() })).toBe(true);
    const rows = await repository.kysely.selectFrom('chat_run_events').select(['id', 'event']).execute();
    expect(rows).toHaveLength(1); expect(await activityCopy(rows[0]!.id)).toMatchObject({ revision: 1 });
  });
  it('refuses first-taint certification of preexisting opaque activity', async () => {
    const uninstalled = new ChatRepository(repository.kysely);
    await uninstalled.appendRunActivities(owner, key.chatId, key.runId, [activity()]); await mark();
    await expect(repository.appendRunActivities(owner, key.chatId, key.runId, [activity('activity_new')])).rejects.toThrow();
    expect(await activityCopy()).toBeNull(); expect(await activityCopy('activity_new')).toBeNull();
  });
  it.each(['abort', 'expiry'] as const)('withholds all live content after %s during actual COMMIT-return', async change => {
    await mark({ expiresAt: future(60_000) }); let clock = new Date(); const controller = new AbortController();
    const adapter = createGoogleActivityCopyAdapter(repository.kysely, { now: () => clock });
    const repo = new ChatRepository(repository.kysely, false, undefined, { ...options, activityWrites: adapter });
    const sink = vi.fn(); repo.registerOutboxSink(sink); const committed = deferred(); const release = deferred();
    const transaction = repo.kysely.transaction.bind(repo.kysely);
    const spy = vi.spyOn(repo.kysely, 'transaction').mockImplementation(() => {
      const builder = transaction(); const execute = builder.execute.bind(builder);
      vi.spyOn(builder, 'execute').mockImplementation(async work => { const result = await execute(work); committed.resolve(); await release.promise; return result; }); return builder;
    });
    const pending = repo.appendRunActivities(owner, key.chatId, key.runId, [activity()], controller.signal).then(() => 'released', () => 'withheld');
    try { await committed.promise; if (change === 'abort') controller.abort(); else clock = new Date(clock.getTime() + 120_000); }
    finally { release.resolve(); spy.mockRestore(); }
    expect(await pending).toBe('withheld'); expect(sink).not.toHaveBeenCalled(); expect(await activityCopy()).not.toBeNull();
  });
  it('keeps a durable idempotency marker when cancellation occurs during deletion COMMIT', async () => {
    await mark(); await repository.appendRunActivities(owner, key.chatId, key.runId, [activity()]); const copy = (await activityCopy())!;
    await repository.kysely.updateTable('chat_runs').set({ status: 'aborted' }).where('id', '=', key.runId).execute();
    const controller = new AbortController(); const committed = deferred(); const release = deferred();
    const transaction = repository.kysely.transaction.bind(repository.kysely);
    const spy = vi.spyOn(repository.kysely, 'transaction').mockImplementation(() => {
      const builder = transaction(); const execute = builder.execute.bind(builder);
      vi.spyOn(builder, 'execute').mockImplementation(async work => { const result = await execute(work); committed.resolve(); await release.promise; return result; }); return builder;
    });
    const pending = activityAdapter.delete({ ownerId: owner.ownerId, entityRef: copy.entityRef, expectedHash: copy.contentHash, signal: controller.signal }).then(() => 'released', () => 'withheld');
    try { await committed.promise; controller.abort(); } finally { release.resolve(); spy.mockRestore(); }
    expect(await pending).toBe('withheld');
    expect(await activityAdapter.delete({ ownerId: owner.ownerId, entityRef: copy.entityRef, expectedHash: copy.contentHash, signal: new AbortController().signal })).toEqual({ status: 'deleted' });
  });
  it('tracks bounded eviction and treats removed event copies as idempotently missing', async () => {
    await mark();
    for (let batch = 0; batch < 5; batch++) await repository.appendRunActivities(owner, key.chatId, key.runId,
      Array.from({ length: 100 }, (_, index) => ({ ...activity(`activity_${String(batch * 100 + index).padStart(3, '0')}`), status: 'completed' as const })));
    const evicted = (await activityCopy('activity_000'))!;
    await repository.appendRunActivities(owner, key.chatId, key.runId, [{ id: 'activity_terminal', chatId: key.chatId, runId: key.runId,
      occurredAt: new Date().toISOString(), type: 'run.status', status: 'completed' }]);
    expect(await activityCopy('activity_terminal')).toMatchObject({ revision: 1 });
    expect((await repository.kysely.selectFrom('chat_run_events').select('id').execute())).toHaveLength(500);
    expect(await activityAdapter.delete({ ownerId: owner.ownerId, entityRef: evicted.entityRef, expectedHash: evicted.contentHash, signal: new AbortController().signal })).toEqual({ status: 'missing' });
  }, 40000);
});

describe('activity worker/write concurrency', () => {
  it('allows a real purge worker to take content locks before an activity writer waiting on its later copy', async () => {
    const context = await mark(); await repository.appendRunActivities(owner, key.chatId, key.runId, [activity('activity_a'), activity('activity_z')]);
    await repository.kysely.updateTable('chat_runs').set({ status: 'completed' }).where('id', '=', key.runId).execute();
    await provenance.requestPurge(owner.ownerId, context.sources[0]!.originId, 'request');
    const claims = [(await provenance.claimPurge('worker'))!, (await provenance.claimPurge('worker'))!];
    const later = (await sql<{ id: string }>`SELECT j.id FROM google_copy_purge_jobs j JOIN google_copy_registry c ON c.id=j.copy_id WHERE c.entity_ref=${googleActivityEntityRef('activity_z')}`.execute(repository.kysely)).rows[0]!.id;
    const claim = claims.find(item => item.jobId === later)!; const entered = deferred(); const proceed = deferred(); const attempted = deferred();
    const db = repository.kysely.withPlugin({ transformQuery(args) { if (JSON.stringify(args.node).includes('ORDER BY entity_ref FOR UPDATE')) attempted.resolve(); return args.node; }, async transformResult(args) { return args.result; } });
    const repo = new ChatRepository(db, false, undefined, { ...options, activityWrites: activityAdapter });
    const deletion = provenance.executeClaim(claim, { derived: async input => { entered.resolve(); await proceed.promise; return activityAdapter.delete(input); } });
    await entered.promise; const writing = repo.appendRunActivities(owner, key.chatId, key.runId, [activity('activity_new')]).then(() => 'written', () => 'denied');
    try { await attempted.promise; } finally { proceed.resolve(); }
    expect(await deletion).toBe('deleted'); expect(await writing).toBe('denied');
    expect((await activityCopy('activity_z'))?.state).toBe('deleted'); expect(await activityCopy('activity_new')).toBeNull();
  });
  it('cancels redaction after a real event row lock wait without changing content or marker', async () => {
    await mark(); await repository.appendRunActivities(owner, key.chatId, key.runId, [activity()]); const copy = (await activityCopy())!;
    await repository.kysely.updateTable('chat_runs').set({ status: 'completed' }).where('id', '=', key.runId).execute();
    const controller = new AbortController(); let pending!: Promise<string>;
    await repository.kysely.transaction().execute(async held => {
      await held.selectFrom('chat_run_events').select('id').forUpdate().execute();
      pending = activityAdapter.delete({ ownerId: owner.ownerId, entityRef: copy.entityRef, expectedHash: copy.contentHash, signal: controller.signal }).then(() => 'deleted', () => 'denied');
      await new Promise(resolve => setTimeout(resolve, 30)); controller.abort();
    });
    expect(await pending).toBe('denied');
    const row = (await sql<{ event: unknown; google_redacted_hash: unknown }>`SELECT event,google_redacted_hash FROM chat_run_events`.execute(repository.kysely)).rows[0]!;
    expect(JSON.stringify(row.event)).toContain('synthetic mail summary'); expect(row.google_redacted_hash).toBeNull();
  });
});

describe('trusted pre-claim run quiescence', () => {
  it('requires host durable admission and dispatch drain before expiry-safe content-free lifecycle SQL', async () => {
    const context = await mark(); await repository.appendRunActivities(owner, key.chatId, key.runId, [activity()]); const copy = (await activityCopy())!;
    await contexts.beginPurge(owner.ownerId, account);
    await expect(repository.finishRun(owner, { chatId: key.chatId, runId: key.runId, outcome: 'aborted', completedAt: new Date().toISOString() })).rejects.toThrow();
    await expect(activityAdapter.quiesceCopy(owner.ownerId, copy.entityRef)).rejects.toThrow();
    let stopped = false; let released = false;
    const observed = repository.kysely.withPlugin({ transformQuery(args) {
      if (args.node.kind === 'UpdateQueryNode') expect(stopped).toBe(true); return args.node;
    }, async transformResult(args) { return args.result; } });
    const adapter = createGoogleActivityCopyAdapter(observed, { quiescence: { async withStoppedRun(target, work) {
      expect(target).toMatchObject({ ownerId: owner.ownerId, chatId: key.chatId, runId: key.runId });
      stopped = true; const result = await work(); expect(released).toBe(false); released = true; return result;
    } } });
    const before = (await repository.kysely.selectFrom('chat_run_events').select('event').executeTakeFirst())!.event;
    expect(await adapter.quiesceCopy(owner.ownerId, copy.entityRef)).toEqual({ quiesced: true, missing: false });
    expect(released).toBe(true); expect((await repository.kysely.selectFrom('chat_run_events').select('event').executeTakeFirst())!.event).toEqual(before);
    expect((await activityCopy())?.contentHash).toBe(copy.contentHash);
    const receipt = await provenance.requestPurge(owner.ownerId, context.sources[0]!.originId, 'request');
    const claim = (await provenance.claimPurge('worker'))!; expect(await provenance.executeClaim(claim, { derived: adapter.delete })).toBe('deleted');
    expect(await provenance.status(owner.ownerId, receipt.id)).toMatchObject({ complete: true });
  });
  it('denies declined admission and never performs lifecycle SQL before cancellation/drain', async () => {
    await mark(); await repository.appendRunActivities(owner, key.chatId, key.runId, [activity()]); const copy = (await activityCopy())!;
    const declined = createGoogleActivityCopyAdapter(repository.kysely, { quiescence: { async withStoppedRun() { return null; } } });
    await expect(declined.quiesceCopy(owner.ownerId, copy.entityRef)).rejects.toThrow();
    const controller = new AbortController();
    const cancelled = createGoogleActivityCopyAdapter(repository.kysely, { quiescence: { async withStoppedRun(_target, work) { controller.abort(); return work(); } } });
    await expect(cancelled.quiesceCopy(owner.ownerId, copy.entityRef, controller.signal)).rejects.toThrow();
    expect((await repository.kysely.selectFrom('chat_runs').select('status').where('id', '=', key.runId).executeTakeFirst())?.status).toBe('accepted');
  });
});

it('rejects oversized persisted payload before its body is returned from PostgreSQL', async () => {
  await mark(); await repository.appendRunActivities(owner, key.chatId, key.runId, [activity()]);
  await sql`UPDATE chat_run_events SET event=jsonb_set(event,'{summary}',to_jsonb(repeat('x',100000)))`.execute(repository.kysely);
  let bounded = false;
  const observed = repository.kysely.withPlugin({ transformQuery(args) { return args.node; }, async transformResult(args) {
    for (const row of args.result.rows) if ('canonical' in row && 'event' in row) { expect(row.event).toBeNull(); expect(row.canonical).toBeNull(); bounded = true; }
    return args.result;
  } });
  const repo = new ChatRepository(observed, false, undefined, { ...options, activityWrites: activityAdapter });
  await expect(repo.appendRunActivities(owner, key.chatId, key.runId, [{ ...activity(), status: 'completed' }])).rejects.toThrow();
  expect(bounded).toBe(true); expect((await activityCopy())?.revision).toBe(1);
});
