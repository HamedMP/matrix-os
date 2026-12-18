import { Hono } from 'hono';
import { createHmac } from 'node:crypto';
import { Kysely } from 'kysely';
import { KyselyPGlite } from 'kysely-pglite';
import { describe, expect, it, vi } from 'vitest';
import { createSlackDevCallbackApp } from '../../packages/platform/src/slack-dev-callback-startup.js';
import { bootstrapPlatformSlack } from '../../packages/platform/src/slack-startup.js';
import { SlackRepository } from '../../packages/platform/src/slack/repository.js';
import { createSlackApp } from '../../packages/platform/src/slack/wiring.js';
import type { SlackDatabase } from '../../packages/platform/src/slack/database.js';

const origin = 'https://slack-dev-1a2b3c4d---matrix-platform-preview-example-ey.a.run.app';

describe('Slack Dev callback app', () => {
  it('reports health before enrollment and preserves the existing Slack unavailable response', async () => {
    const slack = await bootstrapPlatformSlack({
      env: { PLATFORM_PREVIEW: 'true' },
      db: {} as never,
      platformSecret: '',
      platformJwtSecret: '',
    });
    try {
      const app = createSlackDevCallbackApp(origin, slack.routes);
      expect(await (await app.request('/health')).json()).toEqual({ status: 'ok' });
      for (const [path, method] of [
        ['/webhooks/slack/events', 'POST'],
        ['/api/slack/install', 'POST'],
        ['/internal/slack/thread-context/access', 'POST'],
        ['/slack/link', 'GET'],
      ]) {
        const response = await app.request(new URL(path, origin), { method });
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({ error: 'Slack unavailable' });
      }
    } finally {
      await slack.close();
    }
  });

  it('preserves the tagged hostname through Cloud Run TLS termination and exposes no other routes', async () => {
    const routes = new Hono();
    routes.post('/webhooks/slack/events', c => c.json({ challenge: 'fixture' }));
    routes.all('*', c => c.json({ unrelated: true }));
    const app = createSlackDevCallbackApp(origin, routes);
    const taggedHttpOrigin = origin.replace('https:', 'http:');
    const response = await app.request(taggedHttpOrigin + '/webhooks/slack/events', { method: 'POST' });
    expect(await response.json()).toEqual({ challenge: 'fixture' });
    expect((await app.request('https://matrix-platform-preview-example-ey.a.run.app/webhooks/slack/events', {
      method: 'POST', headers: { 'x-forwarded-host': new URL(origin).host },
    })).status).toBe(404);
    for (const path of ['/', '/vps/register', '/vm/some-dev', '/api/auth/session', '/internal/collaboration']) {
      expect((await app.request(origin + path)).status).toBe(404);
    }
  });

  it('acknowledges the callback even while a slow sweep remains in flight', async () => {
    const routes = new Hono();
    routes.post('/webhooks/slack/events', c => c.json({ challenge: 'fixture' }));
    const sweep = Promise.withResolvers<void>();
    const continueCleanup = vi.fn(() => sweep.promise);
    const app = createSlackDevCallbackApp(origin, routes, continueCleanup);
    try {
      const response = await app.request(origin + '/webhooks/slack/events', { method: 'POST' });
      expect(await response.json()).toEqual({ challenge: 'fixture' });
      expect(continueCleanup).toHaveBeenCalledOnce();
    } finally {
      sweep.resolve();
    }
  }, 2_000);

  it('sweeps only expired scoped records when a warm callback receives traffic', async () => {
    const instance = await KyselyPGlite.create();
    const db = new Kysely<SlackDatabase>({ dialect: instance.dialect });
    const cleanup = vi.spyOn(SlackRepository.prototype, 'cleanup');
    const initial = new Date('2026-12-01T12:00:00Z');
    let now = initial;
    const signingSecret = 's'.repeat(32);
    const slack = await createSlackApp({
      db,
      config: { appId: 'A123', clientId: '1.2', clientSecret: 'c'.repeat(32), signingSecret,
        tokenEncryptionKey: Buffer.alloc(32, 32).toString('base64'), publicBaseUrl: origin },
      now: () => now,
      startCleanup: false,
      readOnlyDev: { handle: 'owner-dev', machineId: '1a2b3c4d-1234-4123-8123-123456789abc',
        ownerId: 'user_owner', organizationId: 'org_dev', teamId: 'T123', channelId: 'C123', ownerSlackId: 'U123' },
      resolveActor: async () => null,
      isCurrentMember: async () => false,
      requireOrgAdmin: async () => false,
      authorizeChannelBinding: async () => false,
      authorizeReply: async () => false,
      resolveDestination: async () => ({ ownerId: 'user_owner', runtimeId: 'runtime_dev' }),
      authenticateRuntime: async () => null,
      dispatch: vi.fn(),
    });
    try {
      await cleanup.mock.results[0]!.value;
      const stored = async (table: 'slack_oauth_states' | 'slack_event_receipts') =>
        (await db.selectFrom(table).select('app_id').orderBy('app_id').execute()).map(row => row.app_id);
      const expiresAt = new Date(initial.getTime() + 30_000);
      await db.insertInto('slack_oauth_states').values([
        { hash: 'a'.repeat(64), app_id: 'A123', actor_id: 'user_owner', organization_id: 'org_dev',
          expires_at: expiresAt, installation_generations: null, consumed_at: null },
        { hash: 'b'.repeat(64), app_id: 'A456', actor_id: 'user_owner', organization_id: 'org_dev',
          expires_at: expiresAt, installation_generations: null, consumed_at: null },
        { hash: 'c'.repeat(64), app_id: 'A123', actor_id: 'user_owner', organization_id: 'org_dev',
          expires_at: new Date(initial.getTime() + 120_000), installation_generations: null, consumed_at: null },
      ]).execute();
      await db.insertInto('slack_event_receipts').values({
        app_id: 'A123', team_id: 'T123', event_id: 'EvExpired', digest: 'a'.repeat(64), state: 'completed',
        lease_token: '11111111-1111-4111-8111-111111111111', lease_until: expiresAt, expires_at: expiresAt, destination_owner_id: null,
        destination_runtime_id: null, actor_id: null, slack_user_id: null, organization_id: null,
        channel_id: null, thread_ts: null, event_ts: null, scope_id: null, installation_generation: null,
      }).execute();
      now = new Date(initial.getTime() + 61_000);
      const app = createSlackDevCallbackApp(origin, slack.routes, slack.cleanupIfDue);
      expect((await app.request('/health')).status).toBe(200);
      expect(await stored('slack_oauth_states')).toEqual(['A123', 'A123', 'A456']);

      const timestamp = String(Math.floor(now.getTime() / 1000));
      const body = JSON.stringify({ type: 'url_verification', challenge: 'warm-callback', api_app_id: 'A123' });
      const signature = createHmac('sha256', signingSecret).update(`v0:${timestamp}:${body}`).digest('hex');
      const request = { method: 'POST', body, headers: { 'x-slack-request-timestamp': timestamp, 'x-slack-signature': `v0=${signature}` } };
      expect((await app.request('https://not-the-callback.test/webhooks/slack/events', request)).status).toBe(404);
      expect(await stored('slack_oauth_states')).toEqual(['A123', 'A123', 'A456']);

      const event = () => app.request(origin + '/webhooks/slack/events', request);
      const replies = await Promise.all([event(), event()]);
      for (const response of replies) expect(await response.json()).toEqual({ challenge: 'warm-callback' });
      expect(cleanup.mock.calls).toEqual([['A123'], ['A123']]);
      await cleanup.mock.results[1]!.value;
      expect(await stored('slack_oauth_states')).toEqual(['A123', 'A456']);
      expect(await stored('slack_event_receipts')).toEqual([]);
    } finally {
      try { await slack.close(); }
      finally { cleanup.mockRestore(); await db.destroy(); }
    }
  });
});
