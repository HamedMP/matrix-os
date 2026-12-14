import { createHmac } from 'node:crypto';
import { execFile, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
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

    await expectSingleAgentAdmission(platform, bearer, update);
    expect((await request(update)).status).toBe(403);

    const admission = (payload: object) => platform.request('/vps/managed-update/rollback/consume', {
      method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ...payload, machineId: guest.machineId, handle: 'freeowner' }),
    });
    managedUpdate = 'idle';
    await processUpdates(new Date(dispatchAt.getTime() + 120_000));
    const retryAt = new Date(dispatchAt.getTime() + 1_020_000);
    vi.spyOn(Date, 'now').mockReturnValue(retryAt.getTime());
    await processUpdates(retryAt);
    const retry = JSON.parse(posts(guest)[1]!.body);
    expect(retry.rollbackAttemptId).not.toBe(update.rollbackAttemptId);
    expect((await admission({ ...retry, rollbackProof })).status).toBe(403);
    expect((await admission({ ...retry, rollbackAttemptId: update.rollbackAttemptId })).status).toBe(403);
    const admissions = await Promise.all([admission(retry), admission(retry)]);
    expect(admissions.map(({ status }) => status).sort()).toEqual([204, 403]);
    expect((await admission(retry)).status).toBe(403);
  });

  it('settles an apply after a post-stop phase failure and admits a second guest on the host', async () => {
    const other = await createMetalWakeRig(db, { handle: 'otherowner', clerkUserId: 'user_other', status: 'running' });
    const root = mkdtempSync(join(tmpdir(), 'metal-apply-fault-'));
    try {
      other.ingress.respond = ({ method }) => method === 'POST'
        ? { status: 202, body: { status: 'started' } }
        : { status: 200, body: { managedUpdate: posts(other).length ? 'busy' : 'idle', runningVersion: OLD,
          release: { version: OLD }, build: { sha: '7654321' } } };
      const both = {
        resolveUpstream: (...args: Parameters<typeof guest.substrates.resolveUpstream>) =>
          (args[0].machineId === guest.machineId ? guest : other).substrates.resolveUpstream(...args),
      };
      await service().deploy({ handle: 'freeowner', version: VERSION });
      await processUpdates();
      expect(posts(guest)).toHaveLength(1);
      const apply = runApplyWithPhaseFault(root, 'terminal-runtime', OLD, VERSION);
      expect(apply.status, apply.stderr).toBe(1);
      expect(apply.stdout).toContain('phase fault: terminal-runtime');
      guest.ingress.respond = (): { status: number; body: object } => existsSync(join(root, 'services-stopped'))
        ? { status: 503, body: {} }
        : { status: 200, body: { managedUpdate: 'idle', runningVersion: OLD, release: { version: OLD }, build: { sha: commit } } };
      await service().deploy({ handle: 'otherowner', version: NEW });
      for (const minutes of [2, 32, 120]) {
        await processUpdates(after(minutes), both);
        expect.soft((await row()).metal_update_apply_generation, `apply fence at ${minutes} minutes`).toBeNull();
        expect.soft(posts(other), `second guest at ${minutes} minutes`).toHaveLength(1);
      }
      expect(existsSync(join(root, 'services-stopped'))).toBe(false);
      expect(existsSync(join(root, 'shell-stopped'))).toBe(false);
      const stop = vi.fn(async () => ({ state: 'stopping' as const }));
      const sleeper = createMetalSleeper({ db, readLifecycle: async () => ({ ok: IDLE.ok, status: { ...IDLE.status, busyReasons: [] } }),
        substrate: { kind: 'metal', startsOnDemand: true, resolveUpstream: () => null, stop,
          isSuspended: async () => true, ensureRunning: async () => ({ state: 'running' }) } });
      await sleeper.sleepTick(after(120));
      expect(stop).toHaveBeenCalledOnce();
      expect((await row()).status).toBe('suspended');
    } finally {
      rmSync(root, { recursive: true, force: true });
      await other.close();
    }
  });

  it.each(['stop', 'app-install', 'app-swap', 'host-bin', 'health', 'rollback-restore'])('restores the previous app and services after a %s fault', (failure) => {
    const root = mkdtempSync(join(tmpdir(), 'metal-apply-fault-'));
    try {
      const apply = runApplyWithPhaseFault(root, failure, OLD, VERSION);
      expect(apply.status, apply.stderr).toBe(1);
      expect(apply.stdout).toContain(`phase fault: ${failure}`);
      expect(existsSync(join(root, 'services-stopped'))).toBe(false);
      expect(existsSync(join(root, 'shell-stopped'))).toBe(false);
      expect(readFileSync(join(root, 'app/BUNDLE_VERSION'), 'utf8').trim()).toBe(OLD);
      expect(existsSync(join(root, 'app/.update-error.json'))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('releases a persistently unreachable apply as failed at the settlement deadline', async () => {
    await service().deploy({ handle: 'freeowner', version: VERSION });
    await processUpdates();
    expect(posts(guest)).toHaveLength(1);
    guest.ingress.respond = () => ({ status: 503, body: {} });
    for (const minutes of [2, 32]) {
      await processUpdates(after(minutes));
      expect((await row()).metal_update_apply_generation).toBe(GENERATION);
    }
    await processUpdates(after(120));
    expect(await row()).toMatchObject({
      metal_update_apply_generation: null,
      metal_update_failure: 'settlement_timeout',
      metal_update_retry_at: after(135),
      metal_update_version: VERSION,
    });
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

async function expectSingleAgentAdmission(platform: Hono, bearer: string, update: object) {
  const directory = mkdtempSync(join(tmpdir(), 'metal-rollback-admission-'));
  const request = join(directory, 'pinned-update.json');
  const server = createServer(async (req, res) => {
    try {
      req.setEncoding('utf8');
      let body = '';
      for await (const chunk of req) body += chunk;
      const result = await platform.request(req.url!, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: req.headers.authorization ?? '' }, body,
      });
      res.writeHead(result.status).end();
    } catch (error) {
      res.writeHead(500).end(error instanceof Error ? error.message : 'Fixture failed');
    }
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Loopback fixture did not bind');
    writeFileSync(join(directory, 'fixture.json'), JSON.stringify(update));
    const runAgent = (attempts: number) => promisify(execFile)('bash', ['-euc', `
PINNED_UPDATE_REQUEST="$1/pinned-update.json"
fixture_port="$2"
source distro/customer-vps/host-bin/matrix-update-manifest
log() { printf '%s\n' "$*" >&2; }
curl() {
  test "\${@: -1}" = https://platform.example.test/vps/managed-update/rollback/consume || return 1
  # Relay just the local fixture request to the production handler.
  command curl --disable --silent --max-time 3 --output /dev/null --write-out '%{http_code}' \
    --header "Authorization: Bearer $UPGRADE_TOKEN" --header 'Content-Type: application/json' --data-binary @- \
    "http://127.0.0.1:$fixture_port/vps/managed-update/rollback/consume"
}
run_apply_update() { printf 'admitted\n'; return 1; }
for ((index=0; index<$3; index++)); do
  cp "$1/fixture.json" "$PINNED_UPDATE_REQUEST"
  process_pinned_host_update
  test ! -e "$PINNED_UPDATE_REQUEST"
done
`, 'fixture', directory, String(address.port), String(attempts)], {
      env: { ...process.env, UPGRADE_TOKEN: bearer }, timeout: 5000,
    });
    const running = await runAgent(2);
    expect(running.stdout, running.stderr).toBe('admitted\n');
    expect(running.stderr).toContain('Pinned rollback authorization was refused');
    expect(existsSync(request)).toBe(false);
    const restarted = await runAgent(1);
    expect(restarted.stdout).toBe('');
    expect(restarted.stderr).toContain('Pinned rollback authorization was refused');
    expect(existsSync(request)).toBe(false);
  } finally {
    server.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

function runApplyWithPhaseFault(root: string, phase: string, previous: string, candidate: string) {
  const agent = readFileSync('distro/customer-vps/host-bin/matrix-sync-agent', 'utf8');
  const stop = agent.slice(agent.indexOf('stop_runtime_services()'), agent.indexOf('\n}', agent.indexOf('stop_runtime_services()')) + 2);
  const apply = agent.slice(agent.indexOf('apply_update()'), agent.indexOf('# ── Recovery and rollback'));
  return spawnSync('bash', ['-c', `
set -euo pipefail
${stop}
${apply}
source distro/customer-vps/host-bin/matrix-sync-agent-recovery
APP_DIR="$1/app"
STAGING_DIR="$1"
BIN_DIR="$1/bin"
VERSION_FILE="$APP_DIR/BUNDLE_VERSION"
UPDATE_MARKER="$APP_DIR/.update-available.json"
UPDATE_ERROR_MARKER="$APP_DIR/.update-error.json"
UPDATE_PHASE_MARKER="$1/update-phase"
UPDATE_TRANSACTION_DIR="$1/transaction"
UPDATE_TRANSACTION_STATE="$UPDATE_TRANSACTION_DIR/state"
RELEASE_FILE="$1/release.json"
TERMINAL_RUNTIME_GENERATION_FILE=TERMINAL_RUNTIME_GENERATION
HEALTH_URL=http://fixture.invalid
export ROOT="$1" FAILURE="$2" PREVIOUS="$3" CANDIDATE="$4"
mkdir -p "$APP_DIR" "$APP_DIR.rollback" "$STAGING_DIR/fixture/app" "$STAGING_DIR/fixture/bin" "$UPDATE_TRANSACTION_DIR"
printf '%s\n' "$PREVIOUS" > "$VERSION_FILE"
printf 'v2026.01.01-1\n' > "$APP_DIR.rollback/BUNDLE_VERSION"
printf '{"version":"%s"}\n' "$PREVIOUS" > "$RELEASE_FILE"
cp "$RELEASE_FILE" "$UPDATE_TRANSACTION_DIR/release-metadata"
tar -czf "$ROOT/fixture.tar.gz" -C "$ROOT/fixture" app bin
log() { echo "$*"; }
json_field() { python3 -c 'import json,sys; print(json.load(sys.stdin)[sys.argv[1]])' "$2" <<< "$1"; }
current_version() { cat "$VERSION_FILE"; }
load_trusted_apply_manifest() {
  printf '{"version":"%s","sha256":"%s","size":100,"url":"https://fixture.invalid"}' "$CANDIDATE" "$(sha256sum "$ROOT/fixture.tar.gz" | cut -d' ' -f1)"
}
update_request_identity() { echo fixture; }
pinned_update_can_apply() { :; }
write_prepared_update_marker() { echo "$1" > "$UPDATE_MARKER"; }
ensure_update_headroom() { :; }
write_update_phase() {
  if [ "$1" = "$FAILURE" ]; then echo "phase fault: $1"; return 1; fi
  if [ "$1" = health ] && [ "$FAILURE" = rollback-restore ]; then return 1; fi
  echo "$1" > "$UPDATE_PHASE_MARKER"
}
write_update_error() { echo "$1" > "$UPDATE_ERROR_MARKER"; }
download_bundle() { cp "$ROOT/fixture.tar.gz" "$5"; }
stage_release_metadata() { :; }
prepare_legacy_r2_migration() { :; }
prepare_update_transaction() {
  printf 'matrix-gateway.service:active\nmatrix-shell.service:active\n' > "$UPDATE_TRANSACTION_DIR/systemd.activity"
}
seal_update_transaction() { echo mutating > "$UPDATE_TRANSACTION_STATE"; }
cleanup_update_transaction() { rm -rf "$UPDATE_TRANSACTION_DIR"; }
cleanup_staged_release_metadata() { :; }
cleanup_staged_update_artifacts() { :; }
install_terminal_runtime_bootstrap_helpers() { :; }
install_terminal_runtime_payload() { :; }
install_host_bin_payload() { :; }
update_payload_name_was_added() { return 1; }
resume_symphony_after_update() { :; }
terminal_runtime_is_healthy() { :; }
running_gateway_version() { [ ! -e "$ROOT/services-stopped" ] && current_version; }
restore_update_transaction() {
  if [ "$FAILURE" = rollback-restore ]; then echo "phase fault: rollback-restore"; return 1; fi
  resume_update_transaction_services
}
restore_retired_symphony_after_rollback() { :; }
clear_retired_symphony_rollback_after_rollback() { :; }
cleanup_terminal_runtime_generations() { :; }
curl() { [ ! -e "$ROOT/services-stopped" ]; }
sudo() {
  case "$1" in
    /usr/bin/test) return 1 ;;
    /usr/bin/timeout) return 0 ;;
    chown) return 0 ;;
    mv)
      if [ "$FAILURE" = app-swap ] && [ "$2" = "$STAGING_DIR/bundle-$CANDIDATE/app" ]; then
        echo 'phase fault: app-swap'; return 1
      fi
      command "$@"
      ;;
    systemctl)
      case "$2" in
        cat) return 1 ;;
        is-active)
          case "$*" in
            *matrix-gateway*) [ ! -e "$ROOT/services-stopped" ] ;;
            *matrix-shell*) [ ! -e "$ROOT/shell-stopped" ] ;;
            *) return 1 ;;
          esac ;;
        stop)
          touch "$ROOT/services-stopped" "$ROOT/shell-stopped"
          if [ "$FAILURE" = stop ]; then echo 'phase fault: stop'; return 1; fi
          ;;
        show) echo inactive ;;
        start)
          if [[ "$*" == *matrix-gateway* ]]; then rm -f "$ROOT/services-stopped"; fi
          if [[ "$*" == *matrix-shell* ]]; then rm -f "$ROOT/shell-stopped"; fi
          ;;
        *) return 1 ;;
      esac ;;
    *) command "$@" ;;
  esac
}
run_apply_update pinned "$CANDIDATE" unused false
`, 'fixture', root, phase, previous, candidate], { encoding: 'utf8', timeout: 5000 });
}
