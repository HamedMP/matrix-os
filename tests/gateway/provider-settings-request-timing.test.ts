import { expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { registerSettingsGatewayTiming } from '../../packages/gateway/src/ai-providers/settings-timing.js';
import { createProviderSettingsRoutes } from '../../packages/gateway/src/ai-providers/provider-settings-routes.js';
import { ProviderSettingsStoreError } from '../../packages/gateway/src/ai-providers/provider-settings-store.js';

it('correlates an owner Settings failure with its gateway duration without logging request data', async () => {
  const log = vi.spyOn(console, 'info').mockImplementation(() => undefined);
  try {
    const app = createProviderSettingsRoutes({ store: { getSnapshot: async () => { throw new ProviderSettingsStoreError('projection_unavailable', 503); }, mutate: vi.fn() },
      getPrincipal: () => ({userId: 'private-test-owner'}), canReadNativeAccountMetadata: () => true });
    const reply = await app.request('/provider-settings?private-test-query=private-marker', { headers: {authorization: 'Bearer private-test-value'} });
    expect(reply.status).toBe(503);
    expect(reply.headers.get('server-timing')).toMatch(/settings_total;dur=\d+/);
    const id = reply.headers.get('x-matrix-settings-trace');
    expect(id).toMatch(/^[a-f0-9-]{36}$/);
    const lines = log.mock.calls.filter(([prefix]) => prefix === '[settings-timing]').map(([,row]) => JSON.parse(row));
    expect(lines).toContainEqual(expect.objectContaining({id, stage: 'response', status: 503, ms: expect.any(Number)}));
    expect(JSON.stringify(lines)).not.toContain('private-');
  } finally { log.mockRestore(); }
});

it('distinguishes time before Settings in the gateway from the time until its response headers are ready', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'performance'] });
  const start = Date.UTC(2026, 11, 9);
  vi.setSystemTime(start);
  try {
    const app = new Hono();
    registerSettingsGatewayTiming(app);
    app.use('*', async (_context, next) => { vi.advanceTimersByTime(3100); await next(); });
    app.route('/api/ai', createProviderSettingsRoutes({
      getPrincipal: () => ({}), store: { mutate: vi.fn(), getSnapshot: async () => {
        vi.advanceTimersByTime(70);
        throw new ProviderSettingsStoreError('projection_unavailable', 503);
      } },
    }));
    const response = await app.request('/api/ai/provider-settings');
    const timing = response.headers.get('server-timing');
    expect(timing).toContain(`gateway_dispatch;desc="${start}"`);
    expect(timing).toContain(`gateway_headers_ready;desc="${start + 3170}"`);
    expect(timing).toContain('gateway_total;dur=3170');
    expect(timing).toContain('settings_total;dur=70');
    expect((await app.request('/api/ai/provider-settings/actions')).headers.get('server-timing')).toBeNull();
    vi.stubEnv('NODE_ENV', 'production');
    const production = new Hono();
    registerSettingsGatewayTiming(production);
    production.get('/api/ai/provider-settings', c => c.text('ok'));
    expect((await production.request('/api/ai/provider-settings')).headers.get('server-timing')).toBeNull();
  } finally { vi.unstubAllEnvs(); vi.useRealTimers(); }
});
