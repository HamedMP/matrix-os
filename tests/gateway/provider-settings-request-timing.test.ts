import { expect, it, vi } from 'vitest';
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
