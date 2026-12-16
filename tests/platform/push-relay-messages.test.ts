import { createHash } from 'node:crypto';
import { Kysely } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationDismissDataSchema } from '@matrix-os/contracts/notifications';
import { createPushAdapter, type PushAdapter } from '../../packages/gateway/src/channels/push.js';
import type { AttentionPush } from '../../packages/gateway/src/notifications/copy.js';
import { createPushTokenStore } from '../../packages/gateway/src/notifications/push-tokens.js';
import { bootstrapNotificationDatabase, type NotificationDatabase } from '../../packages/gateway/src/notifications/schema.js';
import type { PlatformDB } from '../../packages/platform/src/db.js';
import { createTestPGlite } from '../helpers/pglite-test-helper.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';
import {
  createFakeExpo,
  createRelayTestApp,
  registerRelayPhone,
  relayCall,
  seedRelayMachine,
  type FakeExpo,
} from './push-relay-support.js';

// Spec 652 C3: for the same event, the relay must build exactly the Expo
// message the gateway's direct path builds today, so moving a computer to the
// relay (C4) changes nothing a phone sees. The direct path here is the real
// gateway push adapter with its real owner token store; only Expo is faked.

const T0 = new Date('2026-12-10T10:00:30.000Z');
const OWNER = 'user_alice';
const IDENTITY = 'identity-phone-1';

function gatewayRelayBody(push: AttentionPush, badge: number, phones: string[], runtimeSlot?: string) {
  // C4's mapping from the router's AttentionPush to the relay body; fixture ids stay within 64 characters.
  const collapseKey = push.kind === 'reply_finished'
    ? (push.target.type === 'chat' ? push.target.chatId : push.target.threadId) : push.id;
  return {
    eventId: push.id, kind: push.kind, title: push.title, body: push.body, target: push.target, collapseKey,
    urgency: push.timeSensitive ? 'high' : 'normal', badge, expiresAt: push.expiresAt, sound: push.sound, phones,
    ...(runtimeSlot ? { runtimeSlot } : {}),
  };
}

const ATTENTION: Array<[string, AttentionPush, string | undefined]> = [
  ['an approval with sound', {
    id: '1f0e8c4a-3b2d-4e5f-8a9b-0c1d2e3f4a5b', ownerId: OWNER, kind: 'approval', title: 'Matrix OS',
    body: 'Your agent needs approval', target: { type: 'chat', chatId: 'chat_alpha' },
    sound: true, timeSensitive: false, expiresAt: new Date(T0.getTime() + 15 * 60_000).toISOString(),
  }, undefined],
  ['a Time Sensitive question on a thread, silent, from a named runtime slot', {
    id: '2a1b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', ownerId: OWNER, kind: 'question', title: 'Matrix OS',
    body: 'Which branch should I use?', target: { type: 'thread', threadId: 'thread_beta' },
    sound: false, timeSensitive: true, expiresAt: new Date(T0.getTime() + 3_600_500).toISOString(),
  }, 'owned-0a1b2c3d'],
  ['a finished reply', {
    id: '3b2c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e', ownerId: OWNER, kind: 'reply_finished', title: 'Matrix OS',
    body: 'Your agent finished a reply', target: { type: 'chat', chatId: 'chat_gamma' },
    sound: true, timeSensitive: false, expiresAt: new Date(T0.getTime() + 24 * 3_600_000).toISOString(),
  }, undefined],
  ['a failed run on a thread', {
    id: '4c3d5e6f-7a8b-4c9d-8e0f-2a3b4c5d6e7f', ownerId: OWNER, kind: 'run_failed', title: 'Matrix OS',
    body: 'Your agent couldn\'t finish a run', target: { type: 'thread', threadId: 'thread_delta' },
    sound: true, timeSensitive: false, expiresAt: new Date(T0.getTime() + 24 * 3_600_000).toISOString(),
  }, undefined],
];

describe('relay messages match the gateway direct path (spec 652 C3)', () => {
  let platformDb: PlatformDB;
  let ownerDb: Kysely<NotificationDatabase>;
  let expo: FakeExpo;
  let token: string;
  let hash: string;
  const adapters: PushAdapter[] = [];

  function gateway(runtimeSlot?: string): PushAdapter {
    const adapter = createPushAdapter({ tokens: createPushTokenStore(ownerDb), handle: 'alice', ownerId: OWNER,
      now: () => T0.getTime(), ...(runtimeSlot ? { runtimeSlot } : {}) });
    adapters.push(adapter);
    return adapter;
  }

  async function directMessages(send: (adapter: PushAdapter) => Promise<unknown>, runtimeSlot?: string) {
    const direct = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => Response.json({
      data: (JSON.parse(String(init?.body)) as unknown[]).map(() => ({ status: 'ok', id: 'direct' })),
    }));
    await send(gateway(runtimeSlot));
    const messages = direct.mock.calls.map(call => JSON.parse(String(call[1]?.body)) as unknown[]).flat();
    direct.mockRestore();
    return messages;
  }

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    ({ db: platformDb } = await createTestPlatformDb());
    const pglite = await createTestPGlite();
    ownerDb = new Kysely<NotificationDatabase>({ dialect: pglite.dialect });
    await bootstrapNotificationDatabase(ownerDb);
    expo = createFakeExpo();
    await seedRelayMachine(platformDb, 'alice', OWNER);
    ({ token, hash } = await registerRelayPhone(platformDb, { clerkUserId: OWNER, seed: 'phone-1', identity: IDENTITY, at: T0 }));
    // The same phone, registered with the computer as it is today.
    await gateway().registerToken(token, 'ios', OWNER, IDENTITY);
  });

  afterEach(async () => {
    for (const adapter of adapters.splice(0)) adapter.dispose();
    vi.useRealTimers();
    vi.restoreAllMocks();
    await ownerDb.destroy();
    await destroyTestPlatformDb(platformDb);
  });

  it.each(ATTENTION)('builds the same push for %s', async (_name, push, runtimeSlot) => {
    const direct = await directMessages(adapter => adapter.sendAttention(push, 7), runtimeSlot);
    const response = await relayCall(createRelayTestApp(platformDb, expo), 'alice', 'push', gatewayRelayBody(push, 7, [hash], runtimeSlot));

    expect(await response.json()).toEqual({ contract: 2, accepted: 1, unmatched: [] });
    expect(direct).toHaveLength(1);
    expect(expo.messages).toStrictEqual(direct);
  });

  it('builds the same dismissal', async () => {
    const eventIds = ['5d4e6f7a-8b9c-4d0e-9f1a-3b4c5d6e7f8a', '6e5f7a8b-9c0d-4e1f-8a2b-4c5d6e7f8a9b'];
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const direct = await directMessages(adapter => adapter.sendDismiss(OWNER,
      eventIds.map(notificationId => ({ notificationId, tokenHash })), 4), 'primary');

    const response = await relayCall(createRelayTestApp(platformDb, expo), 'alice', 'dismiss',
      { eventIds, badge: 4, runtimeSlot: 'primary', phones: [hash] });

    expect(await response.json()).toEqual({ contract: 2, accepted: 1, unmatched: [] });
    expect(direct).toHaveLength(1);
    expect(expo.messages).toStrictEqual(direct);
    // The phone's own parser accepts what the relay sends.
    expect(NotificationDismissDataSchema.safeParse(expo.messages[0]?.data).success).toBe(true);
  });
});
