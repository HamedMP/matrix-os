import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createRelayCallerGuard,
  pushDevicesView,
  registerNotificationRelayRoutes,
} from '../../packages/platform/src/push-devices/index.js';
import { createScopedPlatformDbs, type ScopedPlatformDbs } from './free-tier-postgres-helper.js';
import {
  createFakeExpo,
  registerRelayPhone,
  RELAY_TEST_SECRET,
  relayCall,
  seedRelayMachine,
  type FakeExpo,
} from './push-relay-support.js';

// Spec 652 C3 on real PostgreSQL: two platform instances with their own pools
// share one database. The per-computer limits and the one-send-per-phone rule
// must hold for concurrent relay calls, which a single-session WASM database
// cannot show, and a phone row any instance deletes leaves its removal mark.

const T0 = new Date('2026-12-10T10:00:30.000Z');
const MINUTE = 60_000;

function pushBody(phones: string[], eventId = randomUUID()) {
  return {
    eventId, kind: 'approval', title: 'Matrix OS', body: 'Your agent needs approval',
    target: { type: 'chat', chatId: 'chat_race' }, collapseKey: eventId, urgency: 'normal', badge: 0,
    expiresAt: new Date(T0.getTime() + 3_600_000).toISOString(), sound: true, phones,
  };
}

describe('platform push relay on PostgreSQL (spec 652 C3)', () => {
  let scoped: ScopedPlatformDbs;
  let apps: Hono[];
  let expo: FakeExpo;
  let clock: Date;
  let hash: string;

  beforeAll(async () => {
    scoped = await createScopedPlatformDbs('push_relay', 2);
    await seedRelayMachine(scoped.pools[0], 'alice', 'user_alice');
    ({ hash } = await registerRelayPhone(scoped.pools[0], { clerkUserId: 'user_alice', seed: 'race', at: T0 }));
  }, 60_000);

  afterAll(async () => { await scoped?.close(); });

  beforeEach(async () => {
    await sql`TRUNCATE push_sends, push_rate_windows`.execute(scoped.pools[0].kysely);
    clock = T0;
    expo = createFakeExpo();
    apps = scoped.pools.map((pool) => {
      const app = new Hono();
      registerNotificationRelayRoutes(app, {
        db: pushDevicesView(pool), expo: expo.client, guard: createRelayCallerGuard(pool, RELAY_TEST_SECRET), now: () => clock,
      });
      return app;
    });
  });

  it('admits exactly 10 of 15 concurrent pushes for one computer across two instances', async () => {
    const statuses = await Promise.all(Array.from({ length: 15 }, (_, index) =>
      relayCall(apps[index % 2]!, 'alice', 'push', pushBody([hash])).then(response => response.status)));

    expect(statuses.filter(status => status === 202)).toHaveLength(10);
    expect(statuses.filter(status => status === 429)).toHaveLength(5);
    expect(expo.messages).toHaveLength(10);
  });

  it('admits 60 pushes an hour across two instances, then refuses every instance', async () => {
    for (let minute = 0; minute < 6; minute += 1) {
      clock = new Date(T0.getTime() + minute * MINUTE);
      const statuses = await Promise.all(Array.from({ length: 10 }, (_, index) =>
        relayCall(apps[index % 2]!, 'alice', 'push', pushBody([hash])).then(response => response.status)));
      expect(statuses).toEqual(Array(10).fill(202));
    }
    clock = new Date(T0.getTime() + 6 * MINUTE);
    const statuses = await Promise.all(Array.from({ length: 4 }, (_, index) =>
      relayCall(apps[index % 2]!, 'alice', 'push', pushBody([hash])).then(response => response.status)));

    expect(statuses).toEqual(Array(4).fill(429));
    expect(expo.messages).toHaveLength(60);
  });

  it('sends a repeated event once when both instances receive it at the same time', async () => {
    const body = pushBody([hash]);
    const responses = await Promise.all(apps.map(app => relayCall(app, 'alice', 'push', body)));

    expect(await Promise.all(responses.map(response => response.json()))).toEqual([
      { contract: 2, accepted: 1, unmatched: [] }, { contract: 2, accepted: 1, unmatched: [] },
    ]);
    expect(expo.messages).toHaveLength(1);
    const rows = await sql<{ status: string }>`SELECT status FROM push_sends`.execute(scoped.pools[1].kysely);
    expect(rows.rows).toEqual([{ status: 'accepted' }]);
  });

  it('keeps a removed phone out of unmatched on every instance, whichever platform build deleted its row (AC-21)', async () => {
    // The phone signed in to bob. One instance deletes his row the way platform code from before
    // the marks does, with no mark of its own; another instance answers alice's computer.
    const moved = await registerRelayPhone(scoped.pools[0], { clerkUserId: 'user_bob', seed: 'moved', at: T0 });
    await sql`DELETE FROM push_devices WHERE id = ${moved.id}`.execute(scoped.pools[0].kysely);

    const response = await relayCall(apps[1]!, 'alice', 'push', pushBody([moved.hash]));
    expect(await response.json()).toEqual({ contract: 2, accepted: 0, unmatched: [] });
    expect(expo.messages).toEqual([]);
  });
});
