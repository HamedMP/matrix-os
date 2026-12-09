import { desktopPalette } from '@matrix-os/brand/tokens';
import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';
import { ownedConnectPage } from '../../packages/platform/src/owned-machines/connect-page.js';

// Greptile (#3561): onboarding pages take their colors from @matrix-os/brand, not ad-hoc hex values.
describe('owned computer connect page', () => {
  it.each([false, true])('explains the election result when a cloud workspace exists (%s)', async (hasCloudWorkspace) => {
    const machineId = 'c0ffee01-1234-4123-a456-123456789abc';
    const path = '/vm/alice/~runtime/owned-0123abcd/';
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      expect(init.headers).toMatchObject({ authorization: 'Bearer owner' });
      if (url.endsWith('owned-computers')) return Response.json({ computers: [{ machineId, name: 'Lab', status: 'online' }] });
      if (init.method === 'PUT') {
        expect(JSON.parse(String(init.body))).toEqual({ machineId });
        if (hasCloudWorkspace) return Response.json({ code: 'workspace_on_cloud' }, { status: 409 });
        return Response.json({ host: { machineId, path, name: 'Lab', status: 'online' } });
      }
      return Response.json({ host: null });
    });
    const page = new JSDOM(ownedConnectPage({ code: '', publishableKey: null, nonce: 'n', hostSetup: true }), {
      url: 'https://app.example.com/connect?host=1', runScripts: 'dangerously',
      beforeParse(window) { Object.assign(window, { fetch, Clerk: { user: {}, load: async () => {},
        session: { getToken: async () => 'owner' } } }); },
    });
    try {
      const doc = page.window.document;
      await vi.waitFor(() => expect(doc.querySelector('#hosts button')?.textContent).toBe('Lab'));
      doc.querySelector<HTMLButtonElement>('#hosts button')!.click();
      expect(fetch.mock.calls.filter(([, init]) => init.method === 'PUT')).toHaveLength(0);
      expect(doc.querySelector('#selection-detail')?.textContent).toContain('Lab');
      expect(doc.getElementById('install')?.hidden).toBe(true);
      expect(doc.querySelector('#status')?.textContent).toBe('');
      doc.querySelector<HTMLButtonElement>('#confirm-host')!.click();
      if (hasCloudWorkspace) {
        await vi.waitFor(() => expect(doc.querySelector('#status')?.textContent).toContain('Your workspace lives on your Matrix cloud computer'));
        expect(doc.querySelector('#workspace')?.getAttribute('href')).toBe('/');
        expect(doc.querySelector('#workspace')?.textContent).toBe('Open Matrix');
        expect(doc.activeElement?.id).toBe('workspace');
        return;
      }
      await vi.waitFor(() => expect(doc.querySelector('#workspace')?.getAttribute('href')).toBe(path));
      expect(doc.getElementById('status')?.textContent).toContain('Lab');
      expect(doc.activeElement?.id).toBe('workspace');
    } finally { page.window.close(); }
  });

  it.each(['approve', 'decline'] as const)('lets the owner %s the named pairing request', async action => {
    const nodeId = 'c0ffee01-1234-4123-a456-123456789abc';
    const approvalPath = '/api/auth/compute-nodes/' + nodeId + '/host';
    const fetch = vi.fn(async (path: string, init: RequestInit) => {
      expect(path).toBe(approvalPath);
      expect(init.headers).toMatchObject({ authorization: 'Bearer owner' });
      if (init.method === 'POST') expect(JSON.parse(String(init.body))).toEqual({ revision: 3, hostEpoch: 5 });
      if (init.method === 'DELETE') expect(JSON.parse(String(init.body))).toEqual({ revision: 3, hostEpoch: 5, onlyIfPending: true });
      return Response.json({ name: 'Lab computer', pairedAt: '2026-04-03T10:00:00Z', revision: 3, hostEpoch: 5, status: 'pending' });
    });
    const page = new JSDOM(ownedConnectPage({ code: '', publishableKey: null, nonce: 'n', hostSetup: true, hostRequestNodeId: nodeId }), {
      url: 'https://app.example.com/connect?host=1&node=' + nodeId, runScripts: 'dangerously',
      beforeParse(window) { Object.assign(window, { fetch, Clerk: { user: {}, load: async () => {},
        session: { getToken: async () => 'owner' } } }); },
    });
    try {
      const doc = page.window.document;
      await vi.waitFor(() => expect(doc.getElementById('selection-detail')?.textContent).toContain('Lab computer'));
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(doc.getElementById('install')?.hidden).toBe(true);
      expect(doc.getElementById('pairing-detail')?.textContent).toContain('Paired');
      doc.querySelector<HTMLButtonElement>(action === 'approve' ? '#confirm-host' : '#cancel-host')!.click();
      await vi.waitFor(() => expect(doc.getElementById('status')?.textContent).toContain(action === 'approve' ? 'Setup approved for Lab computer' : 'Setup declined for Lab computer'));
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(fetch.mock.calls[1][1].method).toBe(action === 'approve' ? 'POST' : 'DELETE');
      expect(doc.getElementById('host-intro')?.textContent).toBe('You can close this tab.');
      expect(doc.activeElement?.id).toBe('status');
    } finally { page.window.close(); }
  });

  it('uses brand tokens for the card and button colors', () => {
    const html = ownedConnectPage({ code: 'BCDFGHJK', publishableKey: null, nonce: 'n0nce' });
    const styles = html.slice(html.indexOf('<style'), html.indexOf('</style>'));
    const hexColors = styles.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
    const brand = new Set(Object.values(desktopPalette).map((value) => value.toLowerCase()));
    expect(hexColors.filter((color) => !brand.has(color.toLowerCase()))).toEqual([]);
  });

  // Live preview test (2026-12-05): an expired code showed a message that did not say how to get a new one.
  it('says an expired code expired and gives the command for a new one', () => {
    const html = ownedConnectPage({ code: 'BCDFGHJK', publishableKey: null, nonce: 'n0nce' });
    expect(html).toContain("not_found: 'This code has expired or is not valid. On the computer, run ' + enrollCommand + ' to get a new code, then enter it here.'");
    expect(html).toContain("var enrollCommand = 'sudo matrix-connect enroll'");
    // On a preview the command names that platform instead of production.
    expect(html).toContain("' --platform ' + window.location.origin");
  });
});
