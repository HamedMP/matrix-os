import { generateKeyPairSync } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { triggerMachineSystemUpdate } from '../../../packages/platform/src/customer-vps-support.js';
import { createGithubPermissionResolver } from '../../../packages/platform/src/factory/github-permissions.js';
import { createFactoryGithubTokenMinter } from '../../../packages/platform/src/factory/github-token.js';
import { buildFactoryMachineSecrets } from '../../../packages/platform/src/factory/isolation.js';
const source = { repo: 'acme/app', installationId: 7 } as never;
const endless = () => { const state = { pulled: 0, cancelled: false };
  return { state, response: new Response(new ReadableStream<Uint8Array>({ pull: (c) => { state.pulled += 1; c.enqueue(new Uint8Array(8 * 1024)); }, cancel: () => { state.cancelled = true; } })) }; };
afterEach(() => { vi.unstubAllGlobals(); });
it('cancels an oversized GitHub token or permission response while it streams', async () => {
  const token = endless(), permission = endless();
  const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const minter = createFactoryGithubTokenMinter({ config: { appId: '1', privateKey } as never, fetchImpl: async () => token.response });
  await expect(minter.mint(source, 'read')).rejects.toThrow('GitHub token unavailable');
  const resolver = createGithubPermissionResolver({ minter: { mint: async () => ({ token: 't'.repeat(16), expiresAt: '' }) }, botLogin: 'bot', fetchImpl: async () => permission.response, log: () => {} });
  expect(await resolver.permission(source, { login: 'ada' })).toBeNull();
  expect([token.state.cancelled, token.state.pulled < 32, permission.state.cancelled, permission.state.pulled < 32]).toEqual([true, true, true, true]);
});
it('asks a factory computer to update with its own runtime token, not the handle-wide one', async () => {
  const fetchMock = vi.fn(async () => new Response(null, { status: 202 })); vi.stubGlobal('fetch', fetchMock);
  const machine = { handle: 'alice', machineId: '00000000-0000-4000-8000-000000002730', runtimeSlot: 'emp-1', provisioningClass: 'factory', runtimeTokenEpoch: 2, publicIPv4: '203.0.113.7' } as const;
  await triggerMachineSystemUpdate({ config: { platformSecret: 'platform-secret' } } as never, machine, '{}');
  const [[, init]] = fetchMock.mock.calls as unknown as [[string, RequestInit]];
  expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${buildFactoryMachineSecrets(machine, 'platform-secret', 2).runtimeToken}`);
});
