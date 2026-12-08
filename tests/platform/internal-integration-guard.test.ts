import { describe, it, expect } from 'vitest';
import { Hono } from 'hono';
import { createInternalIntegrationGuard } from '../../packages/platform/src/internal-integration-guard.js';

function setup() {
  const guard = createInternalIntegrationGuard();
  const app = new Hono();
  app.use('*', (c, next) => { c.set('internalContainerHandle', c.req.header('test-handle')!); return next(); });
  app.use('*', guard.middleware);
  let calls = 0;
  app.post('/call', (c) => { calls++; return c.json({ ok: true }); });
  const request = (handle: string, action = 'symphony_poll') => app.request('/call', {
    method: 'POST', headers: { 'content-type': 'application/json', 'test-handle': handle },
    body: JSON.stringify({ service: 'linear', action }),
  });
  return { guard, request, calls: () => calls };
}

describe('internal integration admission before owner DB lookup', () => {
  it('rejects 100 legacy runtimes over repeated five-second-equivalent waves without downstream calls', async () => {
    const { request, calls } = setup();
    for (let wave = 0; wave < 12; wave++) {
      const responses = await Promise.all(Array.from({ length: 100 }, (_, n) => request(`owner-${n}`, 'graphql')));
      expect(responses.every(r => r.status === 410)).toBe(true);
    }
    expect(calls()).toBe(0);
  });
  it('bounds a synchronized fleet burst and returns retry guidance', async () => {
    const { request, calls, guard } = setup();
    const responses = await Promise.all(Array.from({ length: 100 }, (_, n) => request(`owner-${n}`)));
    expect(calls()).toBeLessThanOrEqual(8);
    expect(responses.filter(r => r.status === 429).length).toBeGreaterThanOrEqual(92);
    expect(responses.find(r => r.status === 429)!.headers.get('Retry-After')).toBe('60');
    expect(guard.snapshot().inFlight).toBe(0);
  });
  it('keeps a small bounded budget for grant withdrawals that ordinary calls cannot fill', async () => {
    const guard = createInternalIntegrationGuard();
    const app = new Hono();
    app.use('*', (c, next) => { c.set('internalContainerHandle', c.req.header('test-handle')!); return next(); });
    app.use('*', guard.middleware);
    const held = Promise.withResolvers<void>();
    app.post('/internal/containers/:handle/integrations/call', async c => { await held.promise; return c.json({ ok: true }); });
    app.post('/internal/containers/:handle/integrations/gmail/app-grant', async c => { await held.promise; return c.json({ ok: true }); });
    const post = (handle: string, path: string) => app.request(`/internal/containers/${handle}/integrations/${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'test-handle': handle }, body: JSON.stringify({ service: 'gmail', action: 'send_draft' }) });
    // Eight calls in flight fill the ordinary limit, and one runtime spends its whole call allowance.
    const calls = Array.from({ length: 8 }, (_, n) => post(`owner-${n}`, 'call'));
    await new Promise(resolve => setImmediate(resolve));
    expect((await post('owner-9', 'call')).status).toBe(429);
    const reports = Array.from({ length: 4 }, () => post('owner-0', 'gmail/app-grant'));
    await new Promise(resolve => setImmediate(resolve));
    expect(guard.snapshot()).toMatchObject({ inFlight: 8, withdrawals: 4 });
    // The reserved budget is bounded too: a fifth withdrawal in flight is refused, and so is a flood from one runtime.
    expect((await post('owner-1', 'gmail/app-grant')).status).toBe(429);
    held.resolve();
    expect((await Promise.all([...calls, ...reports])).map(response => response.status)).toEqual(Array(12).fill(200));
    const flood = await Promise.all(Array.from({ length: 30 }, () => post('owner-2', 'gmail/app-grant')));
    expect(flood.filter(response => response.status === 200).length).toBeLessThanOrEqual(10);
    expect(guard.snapshot()).toMatchObject({ inFlight: 0, withdrawals: 0 });
  });
});
