import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../../packages/edge-router/src/sites.js';

/**
 * matrix.page/s/:id (spec 2793 R-SHR-5). Faults detected: a non-GET reaching
 * the platform, visitor query values or cookies forwarded, a cached response,
 * and `s` usable as a site id.
 */
const env = { SITES_PLATFORM_ORIGIN: 'https://platform.example.com', SITES_EDGE_SECRET: 'x'.repeat(40) };
const ID = 'fixed-the-failing-test-Ab3dE6gH9k';

afterEach(() => vi.unstubAllGlobals());

describe('run share edge route', () => {
  it('forwards only the id, with the edge secret, and never caches', async () => {
    const forward = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response('<html></html>', { status: 200, headers: { 'Cache-Control': 'max-age=600', 'set-cookie': 'a=b' } }));
    vi.stubGlobal('fetch', forward);
    const response = await worker.fetch(new Request(`https://matrix.page/s/${ID}?ref=ava-7Q2&utm_source=x`, {
      headers: { cookie: 'session=private', 'cf-connecting-ip': '203.0.113.9' },
    }), env);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('set-cookie')).toBeNull();
    const [url, init] = forward.mock.calls[0]!;
    expect(String(url)).toBe(`https://platform.example.com/public/run-shares/${ID}`);
    const headers = new Headers(init?.headers);
    expect(headers.get('cookie')).toBeNull();
    expect(headers.get('x-matrix-sites-edge')).toBe(env.SITES_EDGE_SECRET);
    expect(headers.get('x-matrix-sites-source')).toBe('203.0.113.9');
  });

  it('refuses non-GET methods, malformed ids and other hosts without calling the platform', async () => {
    const forward = vi.fn();
    vi.stubGlobal('fetch', forward);
    expect((await worker.fetch(new Request(`https://matrix.page/s/${ID}`, { method: 'POST', body: '{}' }), env)).status).toBe(404);
    expect((await worker.fetch(new Request('https://matrix.page/s/short'), env)).status).toBe(404);
    expect((await worker.fetch(new Request(`https://evil.example/s/${ID}`), env)).status).toBe(404);
    expect((await worker.fetch(new Request('https://matrix.page/s'), env)).status).toBe(404);
    expect(forward).not.toHaveBeenCalled();
  });
});
