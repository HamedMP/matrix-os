import { createHmac } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createPostHogErrorTracker } from '@matrix-os/observability';
import { authMiddleware } from '../../packages/gateway/src/auth.js';
import { createInteractionLogger } from '../../packages/gateway/src/logger.js';
import * as pinnedUpdate from '../../packages/gateway/src/pinned-host-update.js';
import { registerSystemOperatorRoutes } from '../../packages/gateway/src/server/system-operator-routes.js';
import { createCustomerVpsRoutes } from '../../packages/platform/src/customer-vps-routes.js';
import { promoteHostBundleChannel, upsertBillingEntitlement, upsertHostBundleRelease, type PlatformDB } from '../../packages/platform/src/db.js';
import { createCustomerVpsService } from '../../packages/platform/src/customer-vps.js';
import { createMetalSleeper } from '../../packages/platform/src/substrates/metal-sleeper.js';
import { buildFreeEntitlement } from '../../packages/platform/src/free-tier/free-entitlement.js';
import { reconcileMetalCustomerUpdates } from '../../packages/platform/src/substrates/metal-customer-updates.js';
import { wakeOnDemandRuntime } from '../../packages/platform/src/substrates/substrate-wake.js';
import { buildPlatformVerificationToken } from '../../packages/platform/src/platform-token.js';
import { issueSyncJwt } from '../../packages/platform/src/sync-jwt.js';
import { createMockCustomerVpsSystemStore, createMockHetznerClient } from './customer-vps-fixtures.js';
import { createTestConfig } from './customer-vps-service-test-helper.js';
import { createMetalWakeRig, GENERATION, INGRESS_TOKEN, VM_ID, type MetalWakeRig } from './metal-wake-rig.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './native-platform-db-test-helper.js';

const SECRET = 'platform-secret';

describe('queued metal customer updates', () => {
  const NOW = new Date('2026-12-01T12:00:00.000Z');
  const VERSION = 'v2026.12.07-3935';
  const OLD = 'v2026.11.27-2196';
  const NEW = 'v2026.12.08-5000';
  const SHA = 'a'.repeat(64);
  const COMMIT = '1234567';
  const HEADROOM = { poolFreeBytes: 500 * 1024 ** 3, thinPool: { dataPercent: 50, metadataPercent: 10 },
    memoryAvailableMiB: 65536, runningVms: 2, suspendedVms: 0 };
  const IDLE = { ok: true, status: { busy: false, busyReasons: [], nextScheduledAt: null, scheduleComplete: true } } as const;

  let db: PlatformDB;
  let guest: MetalWakeRig;
  let managedUpdate: 'idle' | 'busy' | undefined;
  let installed: string;
  let running: string;
  let digest: string;
  let commit: string;
  let readCapacity: ReturnType<typeof vi.fn<() => Promise<typeof HEADROOM>>>;

  function service() {
    return createCustomerVpsService({
      db, config: createTestConfig({ platformSecret: SECRET }), hetzner: createMockHetznerClient(),
      systemStore: createMockCustomerVpsSystemStore(), substrates: guest.substrates, now: () => NOW,
    });
  }

  function respond(target: MetalWakeRig) {
    target.ingress.respond = ({ method, path, headers }) => {
      if (method === 'POST') {
        expect(path).toBe('/api/system/update/pinned');
        expect(headers['x-matrix-host-auth']).toBe(INGRESS_TOKEN);
        managedUpdate = 'busy';
        return { status: 202, body: { status: 'started' } };
      }
      return { status: 200, body: { managedUpdate, runningVersion: running, updateChannel: 'stable',
        release: { version: installed, bundleSha256: digest }, build: { sha: commit } } };
    };
  }

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    guest = await createMetalWakeRig(db, { handle: 'freeowner', status: 'running',
      lastActivityAt: '2026-12-01T10:00:00.000Z', awakeSince: '2026-12-01T10:00:00.000Z' });
    await upsertBillingEntitlement(db, buildFreeEntitlement((await guest.machine())!.clerkUserId, NOW));
    for (const version of [VERSION, NEW]) {
      await upsertHostBundleRelease(db, {
        version, gitCommit: COMMIT, buildTime: NOW.toISOString(),
        bundleKey: `system-bundles/${version}/matrix-host-bundle.tar.gz`, sha256: SHA, size: 100,
      });
    }
    await promoteHostBundleChannel(db, 'stable', VERSION);
    managedUpdate = 'idle';
    installed = OLD;
    running = OLD;
    digest = 'b'.repeat(64);
    commit = '7654321';
    readCapacity = vi.fn(async () => HEADROOM);
    respond(guest);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await guest.close();
    await destroyTestPlatformDb(db);
  });

  const after = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
  const posts = (target: MetalWakeRig) => target.ingress.requests.filter(({ method }) => method === 'POST');
  const processUpdates = (at = NOW, substrates: Pick<typeof guest.substrates, 'resolveUpstream'> = guest.substrates) => {
    const input = { db, platformSecret: SECRET, substrates, now: at, readCapacity };
    return reconcileMetalCustomerUpdates(input);
  };
  const row = () => db.executor.selectFrom('user_machines').selectAll()
    .where('machine_id', '=', guest.machineId).executeTakeFirstOrThrow();
  const setStatus = (status: string) => db.executor.updateTable('user_machines').set({ status })
    .where('machine_id', '=', guest.machineId).execute();

  it('queues a registered channel digest while suspended and applies it through ingress after wake', async () => {
    await setStatus('suspended');
    const routes = createCustomerVpsRoutes({ service: service(), platformSecret: SECRET });
    const result = await routes.request('/deploy', {
      method: 'POST', headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'stable' }),
    });
    expect(await result.json()).toMatchObject({ triggered: 0, queued: 1, failed: 0, results: [] });
    await processUpdates();
    expect(guest.ingress.requests).toHaveLength(0);
    expect(guest.resumeCalls()).toHaveLength(0);

    const lookup = guest.substrates.get('metal');
    if (!lookup.ok) throw new Error('test metal substrate unavailable');
    const { result: wake } = await wakeOnDemandRuntime(db, lookup.substrate, (await guest.machine())!, { now: () => NOW });
    expect(wake.state).toBe('running');
    await processUpdates();
    expect(posts(guest)).toHaveLength(1);
    expect(JSON.parse(posts(guest)[0]!.body)).toMatchObject({ version: VERSION, expectedSha256: SHA, allowRollback: false });
    expect(posts(guest)[0]!.headers['x-matrix-vm-target']).toBe(`${VM_ID}:${GENERATION}`);
    installed = running = VERSION;
    digest = SHA;
    commit = COMMIT;
    managedUpdate = 'idle';
    await processUpdates(after(2));
    expect((await row()).metal_update_request_id).toBeNull();
    expect(posts(guest)).toHaveLength(1);
  });

  it.each(['channel', 'subscription', 'exact'] as const)('does not downgrade a newer installed or running build for %s intent', async (intent) => {
    await setStatus('suspended');
    await service().deploy(intent === 'channel' ? { channel: 'stable' } : intent === 'exact' ? { version: VERSION } : {});
    installed = intent === 'subscription' ? OLD : NEW;
    running = intent === 'subscription' ? NEW : OLD;
    await setStatus('running');

    await processUpdates();

    expect(posts(guest)).toHaveLength(0);
  });

  it('requires explicit rollback authorization scoped to one guest and exact version', async () => {
    installed = running = NEW;
    const config = createTestConfig({ platformSecret: SECRET });
    const platform = new Hono();
    platform.route('/vps', createCustomerVpsRoutes({ service: service(), platformSecret: SECRET, db }));
    const platformOrigin = 'https://platform.example.test';
    const owner = (await guest.machine())!.clerkUserId;
    const bearer = buildPlatformVerificationToken('freeowner', SECRET);
    const jwtSecret = 'test-sync-jwt-signing-secret-for-owners';
    vi.stubEnv('MATRIX_HANDLE', 'freeowner');
    vi.stubEnv('MATRIX_MACHINE_ID', guest.machineId);
    vi.stubEnv('MATRIX_RUNTIME_SLOT', 'primary');
    vi.stubEnv('UPGRADE_TOKEN', bearer);
    vi.stubEnv('PLATFORM_JWT_SECRET', jwtSecret);
    vi.stubEnv('PLATFORM_JWT_PUBLIC_KEY', undefined);
    vi.stubEnv('PLATFORM_INTERNAL_URL', platformOrigin);
    const gateway = new Hono();
    gateway.use('*', authMiddleware(bearer));
    const enqueue = vi.spyOn(pinnedUpdate, 'enqueuePinnedHostUpdate').mockResolvedValue('accepted');
    registerSystemOperatorRoutes({
      app: gateway, homePath: tmpdir(), model: undefined, runningVersion: NEW,
      interactionLogger: createInteractionLogger(tmpdir()), pushAdapter: {} as never,
      posthogErrorTracker: createPostHogErrorTracker({ service: 'matrix-gateway', env: {} }),
      ownerTelemetryDistinctId: 'test', upgradeBodyLimit: bodyLimit({ maxSize: 4096 }),
      logBestEffortFailure: (_context, error) => { throw error; },
    });
    const target = { version: VERSION, handle: 'freeowner', allowRollback: true };
    const deploy = (body: object, secret = config.platformSecret) => platform.request('/vps/deploy', {
      method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    expect((await deploy(target, bearer)).status).toBe(401);
    expect((await deploy({ version: VERSION, allowRollback: true })).status).toBe(400);
    expect((await deploy(target)).status).toBe(200);
    const dispatchAt = new Date();
    await processUpdates(dispatchAt);
    const update = JSON.parse(posts(guest)[0]!.body);
    expect(update).toMatchObject({ version: VERSION, expectedSha256: SHA, allowRollback: true });

    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => typeof url === 'string' && url.startsWith(platformOrigin)
      ? platform.request(url, init) : realFetch(url, init));
    const request = (body: object, token = bearer, headers?: Record<string, string>) => gateway.request('/api/system/update/pinned', {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    const { token } = await issueSyncJwt({ secret: jwtSecret, clerkUserId: owner, handle: 'freeowner',
      gatewayUrl: 'https://freeowner.example.test', runtimeSlot: 'primary' });
    const { rollbackProof, ...pin } = update;
    const proxyOwnerHeaders = { 'x-platform-user-id': owner,
      'x-platform-verified': createHmac('sha256', bearer).update(owner).digest('hex') };
    expect.soft((await request(pin, token)).status).toBe(403);
    expect.soft((await request(pin, bearer, proxyOwnerHeaders)).status).toBe(403);
    expect.soft((await request(update, token)).status).toBe(403);
    expect.soft((await request(update, bearer, proxyOwnerHeaders)).status).toBe(403);
    expect.soft((await request({ ...update, version: OLD })).status).toBe(403);
    expect.soft((await request({ ...update, expectedSha256: 'b'.repeat(64) })).status).toBe(403);
    expect.soft((await request({ ...update, allowRollback: false })).status).toBe(403);
    expect.soft((await request({ ...update, expiresAt: update.expiresAt - 1000 })).status).toBe(403);
    // Keep an otherwise matching active claim after changing the VM generation.
    const machine = db.executor.updateTable('user_machines').where('machine_id', '=', guest.machineId);
    await machine.set({ generation: GENERATION + 1, metal_update_generation: GENERATION + 1,
      metal_update_apply_generation: GENERATION + 1 }).execute();
    expect.soft((await request(update)).status).toBe(403);
    await machine.set({ generation: GENERATION, metal_update_generation: GENERATION,
      metal_update_apply_generation: GENERATION }).execute();
    expect.soft(enqueue).not.toHaveBeenCalled();
    expect(rollbackProof).toMatch(/^[a-f0-9]{64}$/);
    expect((await request(update)).status).toBe(202);
    expect(enqueue).toHaveBeenCalledExactlyOnceWith(update);
  });

  it('refuses a legacy rollback before it can hold the suspend fence and host slot indefinitely', async () => {
    installed = running = NEW;
    await upsertHostBundleRelease(db, {
      version: OLD, gitCommit: COMMIT, buildTime: NOW.toISOString(),
      bundleKey: `system-bundles/${OLD}/matrix-host-bundle.tar.gz`, sha256: SHA, size: 100,
    });
    await service().deploy({ handle: 'freeowner', version: OLD, allowRollback: true });
    await processUpdates();
    expect(posts(guest)).toHaveLength(1);
    expect((await row()).metal_update_apply_generation).toBe(GENERATION);
    // Emulate the guest after the 202 using the agent's real staged-artifact
    // admission. If it installs the legacy bundle, its healthy reply omits managedUpdate.
    const root = mkdtempSync(join(tmpdir(), 'metal-rollback-fixture-'));
    try {
      writeFileSync(join(root, 'release.json'), JSON.stringify({ version: OLD, gitCommit: COMMIT }));
      const staged = spawnSync('bash', ['-c', `
STAGING_DIR="$1"
RELEASE_FILE="$1/installed.json"
log() { :; }
sudo() {
  if [ "$1" = install ]; then cp -- "\${@: -2}"; else "$@"; fi
}
source distro/customer-vps/host-bin/matrix-update-manifest
stage_release_metadata "$1/release.json" "$2" "$3" pinned
`, 'rollback', root, OLD, SHA], { encoding: 'utf8', timeout: 5000 });
      expect(staged.error).toBeUndefined();
      expect([0, 1]).toContain(staged.status);
      if (staged.status === 0) {
        installed = running = OLD;
        digest = SHA;
        commit = COMMIT;
        managedUpdate = undefined;
      } else {
        managedUpdate = 'idle';
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }

    // Keep the worker's existing backoff from starting a fresh attempt while
    // observing the first reservation, even when it was successfully released.
    await db.executor.updateTable('user_machines').set({ metal_update_retry_at: after(121) })
      .where('machine_id', '=', guest.machineId).execute();
    for (const minutes of [2, 32, 120]) {
      await processUpdates(after(minutes));
      expect.soft((await row()).metal_update_apply_generation, `apply fence at ${minutes} minutes`).toBeNull();
      await db.executor.updateTable('user_machines').set({ metal_update_retry_at: after(121) })
        .where('machine_id', '=', guest.machineId).execute();
    }

    const other = await createMetalWakeRig(db, { handle: 'otherowner', clerkUserId: 'user_other', status: 'running' });
    try {
      other.ingress.respond = ({ method }) => method === 'POST'
        ? { status: 202, body: { status: 'started' } }
        : { status: 200, body: { managedUpdate: 'idle', runningVersion: OLD,
          release: { version: OLD }, build: { sha: '7654321' } } };
      await service().deploy({ handle: 'otherowner', version: NEW });
      await processUpdates(after(120), other.substrates);
      expect.soft(posts(other)).toHaveLength(1);
      const stop = vi.fn(async () => ({ state: 'stopping' as const }));
      const sleeper = createMetalSleeper({ db, readLifecycle: async () => ({ ok: IDLE.ok, status: { ...IDLE.status, busyReasons: [] } }),
        substrate: { kind: 'metal', startsOnDemand: true, resolveUpstream: () => null, stop,
          isSuspended: async () => true, ensureRunning: async () => ({ state: 'running' }) } });
      await sleeper.sleepTick(after(120));
      expect(stop).toHaveBeenCalledOnce();
      expect((await row()).status).toBe('suspended');
    } finally {
      await other.close();
    }
  });

  it('leaves legacy guests queued without falling back to an unpinned update command', async () => {
    await service().deploy({ version: VERSION });
    guest.ingress.respond = () => ({ status: 200, body: { runningVersion: OLD, release: { version: OLD } } });

    await processUpdates();

    expect(posts(guest)).toHaveLength(0);
    expect((await row()).metal_update_request_id).not.toBeNull();
  });

  it('preserves the pinned subscription release and backoff when a deploy is repeated', async () => {
    await service().deploy();
    await processUpdates();
    const claimed = await row();
    expect(claimed.metal_update_version).toBe(VERSION);
    await promoteHostBundleChannel(db, 'stable', NEW);
    await service().deploy();

    expect(await row()).toMatchObject({
      metal_update_request_id: claimed.metal_update_request_id,
      metal_update_retry_at: claimed.metal_update_retry_at,
      metal_update_version: VERSION,
    });
  });

  it.each(['digest', 'running build'] as const)('requires matching %s before clearing a request', async (mismatch) => {
    await service().deploy({ version: VERSION });
    installed = running = VERSION;
    digest = mismatch === 'digest' ? 'b'.repeat(64) : SHA;
    commit = mismatch === 'running build' ? '7654321' : COMMIT;
    await processUpdates();

    expect((await row()).metal_update_request_id).not.toBeNull();
  });

  it('keeps an idle guest awake through a 202 and while the guest still reports an active update', async () => {
    const stop = vi.fn(async () => ({ state: 'stopping' as const }));
    const sleeper = createMetalSleeper({ db, readLifecycle: async () => ({ ok: IDLE.ok, status: { ...IDLE.status, busyReasons: [] } }),
      substrate: { kind: 'metal', startsOnDemand: true, resolveUpstream: () => null,
        stop, isSuspended: async () => true, ensureRunning: async () => ({ state: 'running' }) } });
    await service().deploy({ version: VERSION });
    await processUpdates();
    expect(posts(guest)).toHaveLength(1);
    await sleeper.sleepTick(after(1));
    expect(stop).not.toHaveBeenCalled();

    await processUpdates(after(30));
    await sleeper.sleepTick(after(30));
    expect(stop).not.toHaveBeenCalled();
    expect(posts(guest)).toHaveLength(1);

    managedUpdate = 'idle';
    await processUpdates(after(32));
    await sleeper.sleepTick(after(32));
    expect(stop).toHaveBeenCalledOnce();
  });

  it('defers an update when idle sleep has already claimed the running guest', async () => {
    await service().deploy({ version: VERSION });
    const stop = vi.fn(async () => {
      expect((await row()).status).toBe('running');
      await processUpdates();
      expect(posts(guest)).toHaveLength(0);
      return { state: 'stopping' as const };
    });
    const sleeper = createMetalSleeper({ db, readLifecycle: async () => ({ ok: IDLE.ok, status: { ...IDLE.status, busyReasons: [] } }),
      substrate: { kind: 'metal', startsOnDemand: true, resolveUpstream: () => null,
        stop, isSuspended: async () => true, ensureRunning: async () => ({ state: 'running' }) } });

    await sleeper.sleepTick(NOW);

    expect(stop).toHaveBeenCalledOnce();
    expect((await row()).status).toBe('suspended');
    expect((await row()).metal_update_request_id).not.toBeNull();
  });

  it('waits for the same host apply to settle and requires fresh thin-pool headroom', async () => {
    await service().deploy({ version: VERSION });
    await processUpdates();
    expect(posts(guest)).toHaveLength(1);

    const other = await createMetalWakeRig(db, { handle: 'otherowner', clerkUserId: 'user_other', status: 'running' });
    respond(other);
    const both = {
      resolveUpstream: (...args: Parameters<typeof guest.substrates.resolveUpstream>) =>
        (args[0].machineId === guest.machineId ? guest : other).substrates.resolveUpstream(...args),
    };
    try {
      await service().deploy({ handle: 'otherowner', version: VERSION });
      await processUpdates(after(30), both);
      expect(posts(other)).toHaveLength(0);

      installed = running = VERSION;
      digest = SHA;
      commit = COMMIT;
      managedUpdate = 'idle';
      await processUpdates(after(32), both);
      installed = running = OLD;
      digest = 'b'.repeat(64);
      commit = '7654321';
      readCapacity.mockResolvedValueOnce({ ...HEADROOM, thinPool: { dataPercent: 90, metadataPercent: 10 } });
      await processUpdates(after(48), both);
      expect(readCapacity).toHaveBeenCalled();
      expect(posts(other)).toHaveLength(0);

      await processUpdates(after(64), both);
      expect(posts(other)).toHaveLength(1);
    } finally {
      await other.close();
    }
  });
});
