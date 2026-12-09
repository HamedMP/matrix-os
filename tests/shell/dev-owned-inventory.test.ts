// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createOwnedComputersFetchTransport } from '../../shell/src/lib/owned-computers-transport';

const path = '/api/auth/owned-computers';
afterEach(() => { delete document.documentElement.dataset.matrixDevOwnerInventory; vi.unstubAllGlobals(); });
it('sends only the inventory read through an opted-in local door without a Clerk JS token', async () => {
  const fetch = vi.fn(async () => Response.json({ computers: [], limit: 3 }));
  vi.stubGlobal('fetch', fetch);
  const transport = createOwnedComputersFetchTransport(async () => null);
  await expect(transport.get(path)).rejects.toThrow('Sign in required');
  document.documentElement.dataset.matrixDevOwnerInventory = '1';
  await expect(transport.get(path)).resolves.toMatchObject({ computers: [] });
  expect(fetch).toHaveBeenCalledWith(path, expect.objectContaining({ method: 'GET', headers: { accept: 'application/json' } }));
  await expect(transport.get('/api/auth/workspace-host')).rejects.toThrow('Sign in required');
  await expect(transport.remove(path)).rejects.toThrow('Sign in required');
  expect(fetch).toHaveBeenCalledTimes(1);
});
