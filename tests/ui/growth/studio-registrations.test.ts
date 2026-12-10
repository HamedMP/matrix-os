import { createMatrixClient, type ClientTransport } from '@matrix-os/client';
import { describe, expect, it, vi } from 'vitest';
import { shellBanners, studioCommands, visibleEntries } from '../../../packages/ui/src/studio/registry/index.js';
import { registerGrowthStudioSurfaces } from '../../../packages/ui/src/growth/studio-registrations.js';
import { shareLinkSources } from '../../../packages/ui/src/share/share-link-sources.js';

/** WS-16 Studio mounts are flag-gated and removable (D8). Fault: growth UI visible with studio_v2_growth off. */
describe('growth Studio registrations', () => {
  it('registers the celebration banner behind studio_v2_growth and unregisters cleanly', () => {
    const off = registerGrowthStudioSurfaces();
    expect(visibleEntries(shellBanners.list(), () => false).some((entry) => entry.id === 'growth-activation-celebration')).toBe(false);
    expect(visibleEntries(shellBanners.list(), (flag) => flag === 'studio_v2_growth').some((entry) => entry.id === 'growth-activation-celebration')).toBe(true);
    expect(visibleEntries(studioCommands.list(), (flag) => flag === 'studio_v2_growth').map((entry) => entry.title)).toContain('Start an agent');
    expect(visibleEntries(shellBanners.list(), () => false).some((entry) => entry.id === 'growth-first-agent')).toBe(false);
    off();
    expect(studioCommands.list().some((entry) => entry.id === 'growth-start-agent')).toBe(false);
    expect(shellBanners.list().some((entry) => entry.id === 'growth-activation-celebration')).toBe(false);
  });

  it('lists and revokes run links through the selected SDK source and removes it on sign-out', async () => {
    const link = { kind: 'run_page', id: 'review-Ab3dE6gH9k', title: 'Reviewed run', access: 'Anyone with the link', views: 7, expiresAt: null };
    const signal = new AbortController().signal;
    const call = vi.fn<ClientTransport['call']>(async operation =>
      operation === 'growth.runShares.list' ? { links: [link] } : { revoked: true });
    const sdk = createMatrixClient({
      platformUrl: '', gatewayUrl: '', localSlot: 'owned-7', auth: { kind: 'session' }, gatewayTransport: { call },
    });
    const off = registerGrowthStudioSurfaces(undefined, sdk.computer('owned-7').growth.runShares);
    try {
      const source = shareLinkSources.list().find(entry => entry.kind === 'run_page');
      expect(source?.flag).toBe('studio_v2_growth');
      expect(await source!.list({ signal })).toEqual({ links: [link] });
      await source!.revoke(link.id);
      expect(call).toHaveBeenCalledTimes(2);
      expect(call.mock.calls[0]).toEqual(['growth.runShares.list', {}, expect.objectContaining({ signal })]);
      expect(call.mock.calls[1]?.slice(0, 2)).toEqual(['growth.runShares.revoke', { id: link.id }]);
    } finally { off(); }
    expect(shareLinkSources.list().some(entry => entry.kind === 'run_page')).toBe(false);
  });
});
