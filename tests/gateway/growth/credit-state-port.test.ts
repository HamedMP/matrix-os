import { Hono } from 'hono';
import { Kysely } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CREDIT_STATE_PORT, registerGrowth, startGrowthStudio, type GatewayGrowth } from '../../../packages/gateway/src/growth/register.js';
import type { GrowthPlatformClient } from '../../../packages/gateway/src/growth/platform-client.js';
import type { CreditState } from '../../../packages/contracts/src/growth/index.js';
import { createTestPGlite } from '../../helpers/pglite-test-helper.js';

const STATE: CreditState = {
  promotionalRemainingMicrousd: 3_500_000, promotionalGrantedMicrousd: 5_000_000, addonRemainingMicrousd: 1_250_000,
  addonNeverExpires: true, dailyCapMicrousd: null, spentTodayMicrousd: 0, resetAt: '2026-12-09T00:00:00.000Z',
} as CreditState;

/** D20 `growth.creditState`: spendable credit in USD for other modules; null when unknown, never a guess. */
describe('growth credit balance', () => {
  let db: Kysely<any>;
  let growth: GatewayGrowth | undefined;
  beforeEach(async () => { db = new Kysely<any>({ dialect: (await createTestPGlite()).dialect }); });
  afterEach(async () => { await growth?.close(); await db.destroy(); });

  async function start(platform: GrowthPlatformClient, on = true) {
    growth = await registerGrowth({ app: new Hono(), db, env: { MATRIX_FLAGS: 'all' }, platform, log: () => {},
      featureGate: () => ({ isEnabled: async () => on }) });
    return growth.creditBalanceUsd!;
  }

  it('adds promotional and add-on credit, in USD', async () => {
    const balance = await start({ reportMilestone: vi.fn(), creditState: async () => STATE } as unknown as GrowthPlatformClient);
    expect(await balance()).toBe(4.75);
  });

  it('answers null when the platform read fails, growth is off, or there is no platform client', async () => {
    expect(await (await start({ reportMilestone: vi.fn(), creditState: async () => { throw new Error('down'); } } as unknown as GrowthPlatformClient))()).toBeNull();
    await growth!.close();
    expect(await (await start({ reportMilestone: vi.fn(), creditState: async () => STATE } as unknown as GrowthPlatformClient, false))()).toBeNull();
    await growth!.close();
    expect(await (await start({ reportMilestone: vi.fn() } as unknown as GrowthPlatformClient))()).toBeNull();
  });

  it('is provided as growth.creditState from the Studio module, answering null while growth is off', async () => {
    const provided = new Map<string, unknown>();
    const ports = { get: (port: { id: string }) => provided.get(port.id) ?? null, provide: (port: { id: string }, value: unknown) => { provided.set(port.id, value); }, clear() {} };
    const ctx = { app: new Hono(), chatKysely: db, env: { MATRIX_FLAGS: 'all' }, homePath: '/tmp/none', terminalAgents: undefined, ownerIds: ['user_ava'], ports } as never;
    const handle = await startGrowthStudio(ctx);
    expect(CREDIT_STATE_PORT.id).toBe('growth.creditState');
    expect(typeof (provided.get('growth.creditState') as { balanceUsd?: unknown })?.balanceUsd).toBe('function');
    await handle.close?.();
    const offPorts = new Map<string, unknown>();
    const off = await startGrowthStudio({ ...(ctx as object), env: { MATRIX_FLAGS: 'studio_v2' }, ports: { ...ports, provide: (port: { id: string }, value: unknown) => { offPorts.set(port.id, value); }, get: () => null } } as never);
    // Inside the composer growth always mounts and asks its gate per call (D25): off answers null.
    expect(await (offPorts.get('growth.creditState') as { balanceUsd(): Promise<number | null> }).balanceUsd()).toBeNull();
    await off.close?.();
  });
});
