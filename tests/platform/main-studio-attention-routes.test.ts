import { randomUUID } from 'node:crypto';
import { sql, type CompiledQuery } from 'kysely';
import { AttentionItemRefSchema, attentionItemKey } from '@matrix-os/contracts/studio';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eraseOwnerPlatformData } from '../../packages/platform/src/account-deletion/cleanup-data.js';
import { exportOwnerPlatformData } from '../../packages/platform/src/account-deletion/export.js';
import { AccountDeletionRepository } from '../../packages/platform/src/account-deletion/repository.js';
import type { PlatformDB } from '../../packages/platform/src/db.js';
import { createStudioAttentionRepository } from '../../packages/platform/src/studio-attention/repository.js';
import { createApp } from '../../packages/platform/src/main.js';
import { issueSyncJwt } from '../../packages/platform/src/sync-jwt.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';
import { JWT_SECRET, stubOrchestrator } from './proxy-routing-test-utils.js';

const alice = 'user_attention_alice';
const bob = 'user_attention_bob';
const origin = 'https://app.matrix-os.com';
const secret = 'account-deletion-test-secret-for-attention';
const chat = { kind: 'chat', computerId: 'local', chatId: 'chat-exact' };
const terminal = { kind: 'terminal', computerId: 'local', workspaceId: `tws_${'1'.repeat(32)}`,
  tabId: `tt_${'2'.repeat(32)}`, incarnation: `ti_${'3'.repeat(32)}` };
const native = { kind: 'native-terminal', computerId: 'ssh:work', address: 'work/t18b' };
const agent = { kind: 'agent', computerId: 'local', nodeId: 'agent-exact' };
const secondChat = { ...chat, chatId: 'another-chat' };
let db: PlatformDB;

beforeEach(async () => {
  vi.stubEnv('PLATFORM_JWT_SECRET', JWT_SECRET);
  ({ db } = await createTestPlatformDb({ serializeTransactions: true }));
});
afterEach(async () => { vi.unstubAllEnvs(); await destroyTestPlatformDb(db); });

async function token(owner: string, handle = 'attention-test') {
  return (await issueSyncJwt({ secret: JWT_SECRET, clerkUserId: owner, handle,
    gatewayUrl: `${origin}/vm/attention-test`, runtimeSlot: 'primary' })).token;
}

function platform() {
  const app = createApp({ db, orchestrator: stubOrchestrator(), platformSecret: 'test-platform-secret',
    env: { ACCOUNT_DELETION_SECRET: secret } });
  return (op: string, body: unknown, headers: HeadersInit = {}) => app.request(`${origin}/api/v1/studio.attention.${op}`, {
    method: 'POST', headers: new Headers({ host: 'app.matrix-os.com', 'content-type': 'application/json',
      ...Object.fromEntries(new Headers(headers)) }), body: JSON.stringify(body),
  });
}

describe('main owner Attention ingress', () => {
  it('mounts private owner counts before the runtime catch-all', async () => {
    const response = await platform()('counts', {}, { authorization: `Bearer ${await token(alice)}` });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(response.headers.get('cache-control')).toContain('private');
    expect(await response.json()).toMatchObject({ ok: true, result: { archivedTotal: 0, snoozedTotal: 0 } });
  });

  it('archives four mixed items, counts a duplicate scope once, and settles separately', async () => {
    const call = platform();
    const headers = { authorization: `Bearer ${await token(alice)}` };
    for (const item of [chat, terminal, secondChat, agent]) {
      const result = await call('set', { item, action: { type: 'archive' }, scopes: ['computer:local', 'computer:local'] }, headers);
      expect(result.status).toBe(200);
    }
    const fifth = { ...chat, chatId: 'finished-chat' };
    const settled = await call('set', { item: fifth, action: { type: 'settle', reason: 'visit' } }, headers);
    expect(settled.status).toBe(200);
    expect(await (await call('counts', {}, headers)).json()).toMatchObject({ result: { archivedTotal: 4, archived: { 'computer:local': 4 } } });
    expect(await (await call('list', { shelf: 'settled', limit: 1 }, headers)).json()).toMatchObject({
      result: { states: [{ item: fifth, settleReason: 'visit' }], nextCursor: null },
    });
    const archive = await (await call('list', { shelf: 'archived', limit: 2 }, headers)).json();
    expect(archive.result.states).toHaveLength(2);
    expect(archive.result.nextCursor).toEqual(expect.any(String));
    const replacement = { ...terminal, incarnation: `ti_${'4'.repeat(32)}` };
    expect(await (await call('get', { items: [replacement] }, headers)).json()).toEqual({ ok: true, result: { states: [] } });
    const bobHeaders = { authorization: `Bearer ${await token(bob)}` };
    expect(await (await call('counts', {}, bobHeaders)).json()).toMatchObject({ result: { archivedTotal: 0 } });
  });

  it('withholds legacy native state from matching addresses on another device or after birth and SSH enrollment replacement', async () => {
    const call = platform();
    const first = { authorization: `Bearer ${await token(alice, 'attention-device-one')}` };
    const second = { authorization: `Bearer ${await token(alice, 'attention-device-two')}` };
    const local = { ...native, computerId: 'local', address: 't18b' };
    const settledLocal = { ...local, address: 't19b' };
    const archivedTime = new Date();
    const itemKey = (item: unknown) => attentionItemKey(AttentionItemRefSchema.parse(item));
    // Older persisted rows have address-only keys. They remain portable in account export.
    await db.executor.insertInto('studio_attention_items').values([
      { owner: alice, item_key: itemKey(local), item: JSON.stringify(local),
        archived_at: archivedTime, scopes: ['computer:local'], revision: 1, updated_at: archivedTime },
      { owner: alice, item_key: itemKey(settledLocal), item: JSON.stringify(settledLocal),
        settled_at: archivedTime, settle_reason: 'visit', scopes: ['computer:local'], revision: 1, updated_at: archivedTime },
      { owner: alice, item_key: itemKey(native), item: JSON.stringify(native),
        snoozed_at: archivedTime, snooze_until_reply: true, scopes: ['computer:ssh:work'], revision: 1, updated_at: archivedTime },
    ].map((row) => ({ snoozed_at: null, snoozed_until: null, snooze_until_reply: false,
      settled_at: null, settle_reason: null, archived_at: null, ...row }))).execute();
    const eventId = randomUUID();
    await db.executor.insertInto('studio_attention_events').values({
      id: eventId, owner: alice, item_key: itemKey(local), before: null, after_revision: 1, created_at: archivedTime,
    }).execute();

    for (const headers of [first, second]) {
      const byAddress = await call('get', { items: [local, settledLocal, native] }, headers);
      expect(byAddress.status).toBe(200);
      expect(await byAddress.json()).toEqual({ ok: true, result: { states: [] } });
      for (const shelf of ['archived', 'settled', 'snoozed']) {
        expect(await (await call('list', { shelf }, headers)).json()).toEqual({ ok: true, result: { states: [], nextCursor: null } });
      }
      expect(await (await call('counts', {}, headers)).json()).toEqual({
        ok: true, result: { archived: {}, archivedTotal: 0, snoozedTotal: 0 },
      });
    }
    for (const [item, action] of [
      [local, { type: 'archive' }],
      [settledLocal, { type: 'settle', reason: 'visit' }],
      [native, { type: 'snooze', until: 'until-reply' }],
    ]) {
      expect((await call('set', { item, action }, second)).status).toBe(400);
    }
    expect((await call('undo', { eventId }, second)).status).toBe(404);

    const device = 'edb09ae8-c6db-4fc6-9aa4-c34072de398b';
    const otherDevice = '8d6448d3-e8d6-4b9e-8e88-148104ff45bd';
    const unverified = [
      { ...local, deviceId: device, createdAtMs: 42 },
      { ...local, deviceId: otherDevice, createdAtMs: 42 },
      { ...local, deviceId: device, createdAtMs: 43 },
      { ...native, deviceId: device, createdAtMs: 42, enrollmentId: 'replacement-ssh' },
    ];
    for (const item of unverified) {
      expect((await call('set', { item, action: { type: 'settle', reason: 'visit' } }, first)).status).toBe(400);
      expect((await call('get', { items: [item] }, first)).status).toBe(400);
    }
    expect(await exportOwnerPlatformData(db, alice)).toMatchObject({
      studioAttention: {
        items: expect.arrayContaining([
          expect.objectContaining({ item: local, revision: 1 }),
          expect.objectContaining({ item: settledLocal, revision: 1 }),
          expect.objectContaining({ item: native, revision: 1 }),
        ]),
        events: [expect.objectContaining({ id: eventId })],
      },
    });
  });

  it('keeps scoped counts and owner totals consistent across an interleaved committed write', async () => {
    const repository = createStudioAttentionRepository(db.kysely);
    const item = AttentionItemRefSchema.parse(chat);
    await repository.set(alice, { item, action: { type: 'archive' }, scopes: ['computer:local'] });
    const executor = db.kysely.getExecutor();
    const execute = executor.executeQuery.bind(executor);
    let interleaved = false;
    const intercept = vi.spyOn(executor, 'executeQuery').mockImplementation(async <R>(query: CompiledQuery<R>) => {
      const result = await execute(query);
      // The first actual counts statement has returned and released its connection.
      // Commit a write before the repository receives the result and could issue another read.
      if (!interleaved && /count\(DISTINCT item_key\)/i.test(query.sql)) {
        interleaved = true;
        await repository.set(alice, { item, action: { type: 'unarchive' } });
      }
      return result;
    });
    try {
      expect(await repository.counts(alice)).toEqual({ archived: { 'computer:local': 1 }, archivedTotal: 1, snoozedTotal: 0 });
      expect(interleaved).toBe(true);
      expect(await repository.counts(alice)).toEqual({ archived: {}, archivedTotal: 0, snoozedTotal: 0 });
    } finally { intercept.mockRestore(); }
  });

  it('requires an owner origin for cookie writes and keeps undo owner and revision fenced', async () => {
    const call = platform();
    const aliceToken = await token(alice);
    const headers = { authorization: `Bearer ${aliceToken}` };
    const cookie = { cookie: `matrix_app_session=${aliceToken}` };
    const change = { item: chat, action: { type: 'archive' } };
    expect((await call('set', change, { ...cookie, origin: 'https://unrelated.invalid' })).status).toBe(401);
    expect((await call('set', { ...change, owner: bob }, headers)).status).toBe(400);
    const first = await (await call('set', change, { ...cookie, origin, 'sec-fetch-site': 'same-origin' })).json();
    const eventId = first.result.eventId;
    expect(eventId).toEqual(expect.any(String));
    expect((await call('undo', { eventId }, { authorization: `Bearer ${await token(bob)}` })).status).toBe(404);
    const repeat = await (await call('set', change, headers)).json();
    expect(repeat.result).toMatchObject({ eventId: null, state: { revision: 1 } });
    const restored = await call('set', { item: chat, action: { type: 'unarchive' } }, headers);
    expect(restored.status).toBe(200);
    expect((await call('undo', { eventId }, headers)).status).toBe(409);
    const current = await restored.json();
    const undone = await call('undo', { eventId: current.result.eventId }, headers);
    expect(undone.status).toBe(200);
    expect(await undone.json()).toMatchObject({ result: { state: { revision: 3, archivedAt: expect.any(String) } } });
  });

  it('refuses idle-owner undo after expiry and physically sweeps the expired receipt', async () => {
    const call = platform();
    const headers = { authorization: `Bearer ${await token(alice)}` };
    const changed = await (await call('set', { item: chat, action: { type: 'archive' } }, headers)).json();
    const eventId = changed.result.eventId;
    await sql`UPDATE studio_attention_events SET created_at = now() - interval '31 days' WHERE id = ${eventId}`.execute(db.executor);
    expect((await call('undo', { eventId }, headers)).status).toBe(404);
    const repository = createStudioAttentionRepository(db.kysely);
    expect(await repository.sweepExpiredEvents({ batch: 1 })).toBe(1);
    expect(await repository.sweepExpiredEvents({ batch: 1 })).toBe(0);
    expect(await (await call('counts', {}, headers)).json()).toMatchObject({ result: { archivedTotal: 1 } });
  });

  it('exports and erases both owner tables and refuses a scheduled owner write', async () => {
    const call = platform();
    const aliceHeaders = { authorization: `Bearer ${await token(alice)}` };
    const bobHeaders = { authorization: `Bearer ${await token(bob)}` };
    const change = { item: chat, action: { type: 'archive' } };
    expect((await call('set', change, aliceHeaders)).status).toBe(200);
    expect((await call('set', change, bobHeaders)).status).toBe(200);
    const deletion = new AccountDeletionRepository(db.kysely, { secret });
    await deletion.accept({ clerkUserId: alice, appleTokens: [] }, false);
    expect((await call('set', { item: agent, action: { type: 'archive' } }, aliceHeaders)).status).toBe(409);
    expect(await exportOwnerPlatformData(db, alice)).toMatchObject({ studioAttention: {
      items: [{ item: chat }], events: [{ after_revision: 1 }],
    } });
    await eraseOwnerPlatformData(db, alice);
    expect(await exportOwnerPlatformData(db, alice)).toMatchObject({ studioAttention: { items: [], events: [] } });
    expect(await exportOwnerPlatformData(db, bob)).toMatchObject({ studioAttention: {
      items: [{ item: chat }], events: [{ after_revision: 1 }],
    } });
  });
});
