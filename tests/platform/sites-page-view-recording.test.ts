import { describe, expect, it, vi } from 'vitest';
import type { PlatformDB } from '../../packages/platform/src/db.js';
import type { SiteView, SiteViewRecorder } from '../../packages/platform/src/app-activity/recorder.js';
import type { SitesService } from '../../packages/platform/src/sites/service.js';

const viewer = vi.hoisted(() => ({ id: null as string | null }));
vi.mock('../../packages/platform/src/sites/email-viewer-sessions.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../packages/platform/src/sites/email-viewer-sessions.js')>(),
  resolveEmailViewer: vi.fn(async () => viewer.id),
}));
const { createSitePublicRoutes } = await import('../../packages/platform/src/sites/public-routes.js');

const siteId = '11111111-1111-4111-8111-111111111111';
const edgeSecret = 'verified-edge-proof-secret-1234567890';
const site = {
  id: siteId, appSlug: 'launch', title: 'Launch', description: '', slug: 'launch', url: 'https://matrix.page/launch',
  revision: 1, status: 'published' as const, accessMode: 'public' as const, activeVersion: null, versions: [],
  config: { data: {}, forms: [] },
};

function fixture(accessMode: 'public' | 'private_link' | 'private_email', authorized: boolean) {
  const record = vi.fn<(view: SiteView) => void>();
  const views = { record, recordNow: vi.fn(), drain: vi.fn() } as unknown as SiteViewRecorder;
  const current = { ...site, accessMode };
  const service = {
    resolve: vi.fn(async () => current),
    authorize: vi.fn(async () => authorized ? current : null),
  } as unknown as SitesService;
  viewer.id = authorized ? 'user_guest' : null;
  const app = createSitePublicRoutes({ service, edgeSecret, submit: vi.fn(), views,
    email: { db: {} as PlatformDB, enabled: async () => true, secret: 's'.repeat(40), clerkSecretKey: 'sk_test_x',
      publishableKey: 'pk_test_abcdefgh', verify: vi.fn() } });
  return { app, record };
}
const page = (reference: string) => new Request(`https://platform.example.com/${reference}`, { headers: {
  'x-matrix-sites-edge': edgeSecret, 'x-matrix-sites-source': '203.0.113.10',
  'x-matrix-sites-user-agent': 'Mozilla/5.0 Safari/605.1.15', 'x-matrix-sites-referrer': 'https://news.example.com',
} });

describe('Matrix.page view recording', () => {
  it('records public and private-link renders as public views with the edge-forwarded visitor facts', async () => {
    for (const accessMode of ['public', 'private_link'] as const) {
      const { app, record } = fixture(accessMode, true);
      const response = await app.request(page(siteId));
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('<iframe');
      expect(record).toHaveBeenCalledExactlyOnceWith({ siteId, userAgent: 'Mozilla/5.0 Safari/605.1.15',
        viewer: { kind: 'public', clientIp: '203.0.113.10', referrer: 'https://news.example.com' } });
    }
  });

  it('records an authorized email viewer under their grant identity', async () => {
    const { app, record } = fixture('private_email', true);
    expect((await app.request(page(siteId))).status).toBe(200);
    expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ siteId, viewer: { kind: 'invited', viewerId: 'user_guest' } }));
  });

  it('records nothing for sign-in and claim gates', async () => {
    for (const accessMode of ['private_link', 'private_email'] as const) {
      const { app, record } = fixture(accessMode, false);
      const response = await app.request(page(siteId));
      expect(response.status).toBe(200);
      expect(await response.text()).not.toContain('<iframe');
      expect(record).not.toHaveBeenCalled();
    }
  });
});
