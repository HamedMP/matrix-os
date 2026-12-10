import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { insertUserMachine, upsertBillingEntitlement, type PlatformDB } from '../../packages/platform/src/db.js';
import { buildFreeEntitlement } from '../../packages/platform/src/free-tier/free-entitlement.js';
import {
  createFreeCapacityMonitorRoutes,
  readFreeCapacitySummary,
  SECOND_HOST_THRESHOLD,
} from '../../packages/platform/src/free-tier/capacity-monitor.js';
import { createMetalHostsRepository } from '../../packages/platform/src/substrates/metal-hosts-repository.js';
import { createApp as createPlatformApp } from '../../packages/platform/src/main.js';
import { shutdownPlatformApp } from '../../packages/platform/src/shutdown-platform-app.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';

/**
 * Read-only free capacity summary for the operator's capacity monitor
 * (ENG-735). Faults detected: the summary readable without its dedicated
 * token or with the platform operator secret, an unset token opening the
 * route, owner identifiers or raw database errors leaking to the caller,
 * previews or deleted VMs counted as committed host memory, and the second
 * host warning missing at the 70% line.
 */

const TOKEN = 'm'.repeat(40);
const NOW = new Date('2026-12-07T12:00:00.000Z');
const ADMITTED = new Date('2026-12-01T12:00:00.000Z');
const CONFIG = { maxRuntimes: 300, inviteRequired: false };
const auth = { authorization: `Bearer ${TOKEN}` };

describe('free capacity monitor', () => {
  let db: PlatformDB;
  beforeEach(async () => { ({ db } = await createTestPlatformDb()); });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  const hosts = () => createMetalHostsRepository(db.kysely);
  async function addHost(id: string, admissionCeilingMib: number, status: 'active' | 'draining' = 'active') {
    await hosts().upsert({
      id, name: id, apiUrl: `https://${id}.metal.example.test:8443`, ingressHost: `${id}.metal.example.test`,
      status, memoryCapacityMib: admissionCeilingMib + 16384, admissionCeilingMib,
    });
  }
  async function addVm(input: {
    machineId: string; owner: string; host: string; status: string;
    preview?: boolean; deleted?: boolean; free?: boolean;
  }) {
    // Admitted well before NOW, so only a live VM keeps an owner counted.
    if (input.free !== false && !input.preview) await upsertBillingEntitlement(db, buildFreeEntitlement(input.owner, ADMITTED));
    await insertUserMachine(db, {
      machineId: input.machineId, clerkUserId: input.owner, handle: input.owner.replace('user_', ''),
      status: input.status, substrate: 'metal', metalHostId: input.host, imageVersion: 'test',
      provisionedAt: NOW.toISOString(), activationState: 'authorized',
      ...(input.preview ? { provisioningClass: 'preview' as const, runtimeSlot: input.owner.replace('user_', '') } : {}),
      ...(input.deleted ? { deletedAt: NOW.toISOString() } : {}),
    });
  }

  it('summarizes counts and committed host memory without owner data', async () => {
    await addHost('metal-ams-1', 32768);
    await addVm({ machineId: 'm1', owner: 'user_a', host: 'metal-ams-1', status: 'running' });
    await addVm({ machineId: 'm2', owner: 'user_b', host: 'metal-ams-1', status: 'suspended' });
    await addVm({ machineId: 'm3', owner: 'user_c', host: 'metal-ams-1', status: 'provisioning' });
    // Not committed: a failed build, a deleted VM, and a paid owner is still a customer VM.
    await addVm({ machineId: 'm4', owner: 'user_d', host: 'metal-ams-1', status: 'failed' });
    await addVm({ machineId: 'm5', owner: 'user_e', host: 'metal-ams-1', status: 'deleted', deleted: true });
    await addVm({ machineId: 'm6', owner: 'user_paid', host: 'metal-ams-1', status: 'running', free: false });
    await addVm({ machineId: 'm7', owner: 'user_pr-1', host: 'metal-ams-1', status: 'running', preview: true });

    // A VM left mid-transition (a failed hostd call) still holds its memory.
    await addVm({ machineId: 'm8', owner: 'user_f', host: 'metal-ams-1', status: 'suspending' });
    await addVm({ machineId: 'm9', owner: 'user_g', host: 'metal-ams-1', status: 'resuming' });

    const summary = await readFreeCapacitySummary(db, { config: CONFIG, hosts: hosts(), now: NOW });
    expect(summary).toEqual({
      maxRuntimes: 300,
      // Live VMs (five) plus the retryable failed build and the recent deleted one: both still pending (ENG-735).
      countedOwners: 7,
      running: 2,
      suspended: 1,
      previewsRunning: 1,
      hosts: [{
        name: 'metal-ams-1', status: 'active', memoryCapacityMib: 49152, admissionCeilingMib: 32768,
        // Floors: six customer VMs at 2048 MiB and one preview at 4096 MiB.
        committedMib: 6 * 2048 + 4096,
      }],
      committedMib: 16384,
      admissionCeilingMib: 32768,
      secondHostThreshold: SECOND_HOST_THRESHOLD,
      secondHostRecommended: false,
    });
    expect(JSON.stringify(summary)).not.toContain('user_');
  });

  it('recommends a second host once committed memory reaches 70% of the admission ceiling', async () => {
    await addHost('metal-ams-1', 10240);
    for (let index = 0; index < 3; index += 1) {
      await addVm({ machineId: `m${index}`, owner: `user_${index}`, host: 'metal-ams-1', status: 'running' });
    }
    // 6144 of 10240 MiB is 60%.
    expect((await readFreeCapacitySummary(db, { config: CONFIG, hosts: hosts(), now: NOW })).secondHostRecommended).toBe(false);
    await addVm({ machineId: 'm9', owner: 'user_9', host: 'metal-ams-1', status: 'suspended' });
    // 8192 of 10240 MiB is 80%.
    expect((await readFreeCapacitySummary(db, { config: CONFIG, hosts: hosts(), now: NOW })).secondHostRecommended).toBe(true);
  });

  it('recommends a host when no active host can admit', async () => {
    await addHost('metal-ams-1', 10240, 'draining');
    const summary = await readFreeCapacitySummary(db, { config: CONFIG, hosts: hosts(), now: NOW });
    expect(summary).toMatchObject({ hosts: [], admissionCeilingMib: 0, secondHostRecommended: true });
  });

  describe('route', () => {
    const app = (options: { token?: string | undefined; config?: typeof CONFIG | undefined } = {}) =>
      createFreeCapacityMonitorRoutes({
        db, token: 'token' in options ? options.token : TOKEN, config: 'config' in options ? options.config : CONFIG,
        hosts: hosts(), now: () => NOW, logError: () => {},
      });

    it('answers the summary with the dedicated token, uncached', async () => {
      await addHost('metal-ams-1', 20480);
      const response = await app().request('/', { headers: auth });
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toMatchObject({ maxRuntimes: 300, secondHostRecommended: false });
    });

    it('rejects a missing or wrong token', async () => {
      expect((await app().request('/')).status).toBe(401);
      expect((await app().request('/', { headers: { authorization: 'Bearer wrong' } })).status).toBe(401);
      expect((await app().request('/', { headers: { authorization: TOKEN } })).status).toBe(401);
    });

    it('stays closed while the token is unset or too short, or the free tier is off', async () => {
      for (const token of [undefined, '', 'short']) {
        const response = await app({ token }).request('/', { headers: { authorization: `Bearer ${token ?? ''}` } });
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({ error: 'unavailable' });
      }
      expect((await app({ config: undefined }).request('/', { headers: auth })).status).toBe(503);
    });

    it('accepts no query parameters and no other method', async () => {
      expect((await app().request('/?owner=user_a', { headers: auth })).status).toBe(400);
      expect((await app().request('/', { method: 'POST', headers: auth, body: '{}' })).status).toBe(404);
    });

    it('returns a generic error when the database fails', async () => {
      const routes = app();
      await destroyTestPlatformDb(db);
      const response = await routes.request('/', { headers: auth });
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: 'internal_error' });
      ({ db } = await createTestPlatformDb());
    });

    it('is mounted on the platform app behind its own token, not the operator secret', async () => {
      const platformSecret = 'p'.repeat(40);
      const platformApp = createPlatformApp({
        db, orchestrator: {} as never, platformSecret,
        env: { MATRIX_FREE_TIER_CAPACITY_MONITOR_TOKEN: TOKEN }, freeTier: { config: CONFIG },
      });
      try {
        expect((await platformApp.request('/internal/free-capacity', { headers: auth })).status).toBe(200);
        const operator = await platformApp.request('/internal/free-capacity', { headers: { authorization: `Bearer ${platformSecret}` } });
        expect(operator.status).toBe(401);
      } finally { await shutdownPlatformApp(platformApp); }
    });
  });
});
