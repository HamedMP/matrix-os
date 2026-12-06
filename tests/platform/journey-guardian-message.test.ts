import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createJourneyRoutes } from '../../packages/platform/src/journey-routes.js';
import type { PlatformDB } from '../../packages/platform/src/db.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './native-platform-db-test-helper.js';
import {
  ensureGuardianState,
  getGuardianState,
  reserveGuardianMessage,
} from '../../packages/platform/src/database/onboarding-guardian.js';

describe('platform/journey guardian help card', () => {
  let db: PlatformDB;
  beforeEach(async () => { ({ db } = await createTestPlatformDb()); });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  function routes(overrides: Partial<Parameters<typeof createJourneyRoutes>[0]> = {}) {
    return createJourneyRoutes({
      db,
      resolveUserId: async () => 'user_123',
      appOrigin: 'https://app.matrix-os.com',
      maxProvisionAttempts: 3,
      now: () => new Date('2026-06-11T12:00:00.000Z'),
      ...overrides,
    });
  }

  describe('guardian help on the journey', () => {
    const T = new Date('2026-06-11T12:00:00.000Z');
    async function seedMessage(clerkUserId = 'user_123', incidentId = 'ginc_1', now = new Date('2026-06-11T11:00:00.000Z')) {
      await ensureGuardianState(db, { clerkUserId, now: new Date('2026-06-11T10:00:00.000Z') });
      const reserved = await reserveGuardianMessage(db, {
        clerkUserId, incidentId, surface: 'pre_vps', text: 'Your payment is still settling.', now,
      });
      if (!reserved.ok) throw new Error(`reserve failed: ${reserved.reason}`);
      return reserved.id;
    }
    const dismiss = (app: ReturnType<typeof routes>, id: string, init: RequestInit = {}) =>
      app.request(`/api/journey/guardian-message/${id}/dismiss`, { method: 'POST', ...init });
    const mute = (app: ReturnType<typeof routes>, body: unknown) => app.request('/api/journey/guardian-mute', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });

    it('GET carries the active pre-VPS message with exactly id, text, createdAt and dismissible', async () => {
      const id = await seedMessage();
      const body = await (await routes().request('/api/journey')).json();
      expect(body.guardianMessage).toEqual({
        id, text: 'Your payment is still settling.', createdAt: '2026-06-11T11:00:00.000Z', dismissible: true,
      });
    });

    it('GET omits guardianMessage when there is none, it expired, or it was dismissed', async () => {
      expect((await (await routes().request('/api/journey')).json()).guardianMessage).toBeUndefined();
      await seedMessage('user_123', 'ginc_old', new Date('2026-06-01T11:00:00.000Z'));
      expect((await (await routes().request('/api/journey')).json()).guardianMessage).toBeUndefined();
      const id = await seedMessage('user_123', 'ginc_new');
      expect((await dismiss(routes(), id)).status).toBe(204);
      expect((await (await routes().request('/api/journey')).json()).guardianMessage).toBeUndefined();
    });

    it('GET hides the message while the user is muted', async () => {
      await seedMessage();
      expect((await mute(routes(), { muted: true })).status).toBe(204);
      expect((await (await routes().request('/api/journey')).json()).guardianMessage).toBeUndefined();
      expect((await mute(routes(), { muted: false })).status).toBe(204);
      expect((await (await routes().request('/api/journey')).json()).guardianMessage).toBeDefined();
    });

    it('GET still answers the journey without the message when the message lookup fails', async () => {
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const failing = new Proxy(db, {
        get(target, prop, receiver) {
          if (prop !== 'executor') return Reflect.get(target, prop, receiver);
          const executor = Reflect.get(target, prop, receiver);
          return new Proxy(executor, {
            get(exec, key, r) {
              const value = Reflect.get(exec, key, r);
              if (key !== 'selectFrom') return typeof value === 'function' ? value.bind(exec) : value;
              return (table: string) => {
                if (String(table).startsWith('onboarding_guardian')) throw new Error('guardian table down');
                return exec.selectFrom(table as never);
              };
            },
          });
        },
      });
      const res = await routes({ db: failing as PlatformDB }).request('/api/journey');
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.phase).toBe('plan_required');
      expect(body.guardianMessage).toBeUndefined();
      errSpy.mockRestore();
    });

    it('dismiss: 204 for the owner, then 404 when repeated', async () => {
      const id = await seedMessage();
      const res = await dismiss(routes(), id);
      expect(res.status).toBe(204);
      expect(res.headers.get('cache-control')).toBe('no-store');
      const again = await dismiss(routes(), id);
      expect(again.status).toBe(404);
      expect(await again.json()).toEqual({ error: 'Not found' });
    });

    it("dismiss: another user's message is a generic 404 and stays active for its owner", async () => {
      const id = await seedMessage('user_other');
      const res = await dismiss(routes(), id);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'Not found' });
      const owner = routes({ resolveUserId: async () => 'user_other' });
      expect((await (await owner.request('/api/journey')).json()).guardianMessage?.id).toBe(id);
    });

    it('dismiss: 404 for an unknown well-formed id, 400 for a malformed id', async () => {
      expect((await dismiss(routes(), `gmsg_${'a'.repeat(32)}`)).status).toBe(404);
      for (const bad of ['gmsg_XYZ', `gmsg_${'A'.repeat(32)}`, `ginc_${'a'.repeat(32)}`, `gmsg_${'a'.repeat(33)}`]) {
        const res = await dismiss(routes(), bad);
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ error: 'Invalid request' });
      }
    });

    it('dismiss and mute: 401 without a journey user', async () => {
      const app = routes({ resolveUserId: async () => null });
      expect((await dismiss(app, `gmsg_${'a'.repeat(32)}`)).status).toBe(401);
      expect((await mute(app, { muted: true })).status).toBe(401);
    });

    it('dismiss and mute: 413 for a body over 1 KB', async () => {
      const big = JSON.stringify({ muted: true, pad: 'x'.repeat(1024) });
      expect((await mute(routes(), big)).status).toBe(413);
      expect((await dismiss(routes(), `gmsg_${'a'.repeat(32)}`, {
        headers: { 'content-type': 'application/json' }, body: big,
      })).status).toBe(413);
    });

    it('mute sets and clears the flag', async () => {
      await ensureGuardianState(db, { clerkUserId: 'user_123', now: T });
      const res = await mute(routes(), { muted: true });
      expect(res.status).toBe(204);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect((await getGuardianState(db, 'user_123'))?.muted).toBe(true);
      expect((await mute(routes(), { muted: false })).status).toBe(204);
      expect((await getGuardianState(db, 'user_123'))?.muted).toBe(false);
    });

    it('mute is a 204 no-op for a user the guardian does not track', async () => {
      expect((await mute(routes(), { muted: true })).status).toBe(204);
      expect(await getGuardianState(db, 'user_123')).toBeUndefined();
    });

    it('mute: 400 for a missing or non-boolean flag or invalid JSON', async () => {
      for (const body of [{}, { muted: 'yes' }, '{not json', { muted: true, extra: 1 }]) {
        const res = await mute(routes(), body);
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ error: 'Invalid request' });
      }
    });

    it('dismiss and mute: generic 503 when the store fails', async () => {
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const broken = { ...db, executor: new Proxy({}, { get() { throw new Error('connection refused at /secret/path'); } }) };
      const app = routes({ db: broken as PlatformDB });
      const d = await dismiss(app, `gmsg_${'a'.repeat(32)}`);
      expect(d.status).toBe(503);
      expect(JSON.stringify(await d.json())).not.toContain('secret');
      const m = await mute(app, { muted: true });
      expect(m.status).toBe(503);
      expect(JSON.stringify(await m.json())).not.toContain('secret');
      errSpy.mockRestore();
    });
  });
});
