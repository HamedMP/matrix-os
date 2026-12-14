import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fundedHostActivationRevisionInput } from '@matrix-os/contracts';
import { createAiFundedPolicyRepository } from '../../packages/platform/src/ai-funded-policy-repository.js';
import { createPreviewRuntimeAccessActivator } from '../../packages/platform/src/preview-runtime-activation.js';
import { loadPreviewRuntimeAccessConfig } from '../../packages/platform/src/preview-runtime-access.js';
import { Hono } from 'hono';
import { Agent } from 'undici';
import { createCustomerVpsRoutes } from '../../packages/platform/src/customer-vps-routes.js';
import { createPreviewTerminalRunRelay } from '../../packages/platform/src/customer-vps-preview-relay.js';
import { insertUserMachine, promoteHostBundleChannel, upsertBillingEntitlement, upsertHostBundleRelease, type PlatformDB } from '../../packages/platform/src/db.js';
import { createCustomerVpsService } from '../../packages/platform/src/customer-vps.js';
import { hashRegistrationToken } from '../../packages/platform/src/customer-vps-auth.js';
import { createFleetRuntimeProbe, probeMetalPreviewRuntime } from '../../packages/platform/src/runtime-probes.js';
import { createMetalSleeper } from '../../packages/platform/src/substrates/metal-sleeper.js';
import { buildFreeEntitlement } from '../../packages/platform/src/free-tier/free-entitlement.js';
import { reconcileMetalCustomerUpdates } from '../../packages/platform/src/substrates/metal-customer-updates.js';
import { wakeOnDemandRuntime } from '../../packages/platform/src/substrates/substrate-wake.js';
import { buildPlatformVerificationToken } from '../../packages/platform/src/platform-token.js';
import { createMockCustomerVpsSystemStore, createMockHetznerClient } from './customer-vps-fixtures.js';
import { createTestConfig } from './customer-vps-service-test-helper.js';
import { createMetalWakeRig, GENERATION, INGRESS_TOKEN, VM_ID, type MetalWakeRig } from './metal-wake-rig.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './native-platform-db-test-helper.js';

/**
 * Exact-version deploys to metal previews (spec 2712, ENG-629). A metal VM has
 * no public IPv4, so `/vps/deploy` must reach it through the host ingress, and
 * previews still require an explicit handle. Customer rollouts are queued
 * durably and use the generation-fenced ingress when the customer VM runs.
 */

const PREVIEW = 'pr-4400';
const VERSION = 'v2026.12.01-pr4400-1-1-abcdef0';
const SECRET = 'platform-secret';

describe('customer VPS deploy to metal previews', () => {
  let db: PlatformDB;
  let rig: MetalWakeRig;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    rig = await createMetalWakeRig(db, {
      handle: PREVIEW, runtimeSlot: PREVIEW, provisioningClass: 'preview', status: 'running',
      clerkUserId: 'user_previewowner',
    });
    rig.ingress.respond = (request) => request.path === '/api/system/update'
      ? { status: 202, body: { status: 'updating' } } : undefined;
  });

  afterEach(async () => {
    await rig.close();
    await destroyTestPlatformDb(db);
  });

  function service() {
    return createCustomerVpsService({
      db, config: createTestConfig({ platformSecret: SECRET }), hetzner: createMockHetznerClient(),
      systemStore: createMockCustomerVpsSystemStore(), substrates: rig.substrates,
      tokenFactory: () => ({ token: 'registration-token', hash: hashRegistrationToken('registration-token'),
        expiresAt: '2099-01-01T00:00:00.000Z' }),
      now: () => new Date('2026-12-01T12:00:00.000Z'),
    });
  }

  it('sends a targeted exact-version deploy to a metal preview through the host ingress', async () => {
    const result = await service().deploy({ handle: PREVIEW, version: VERSION });

    expect(result).toMatchObject({ triggered: 1, failed: 0 });
    const updates = rig.ingress.requests.filter((request) => request.path === '/api/system/update');
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ method: 'POST', body: JSON.stringify({ version: VERSION }) });
    expect(updates[0]!.headers.authorization).toBe(`Bearer ${buildPlatformVerificationToken(PREVIEW, SECRET)}`);
    expect(updates[0]!.headers['x-matrix-host-auth']).toBe(INGRESS_TOKEN);
    expect(updates[0]!.headers['x-matrix-vm-target']).toBe(`${VM_ID}:${GENERATION}`);
  });

  it('reports a sleeping metal preview as a failed deploy without waking it', async () => {
    rig.ingress.asleepResponses = 1;

    const result = await service().deploy({ handle: PREVIEW, version: VERSION });

    expect(result).toMatchObject({ triggered: 0, failed: 1, results: [{ handle: PREVIEW, status: 'failed', error: 'unreachable' }] });
    expect(rig.resumeCalls()).toHaveLength(0);
  });
});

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
  let managedUpdate: 'idle' | 'busy';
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
    const target = { version: VERSION, handle: 'freeowner', allowRollback: true };
    const routes = createCustomerVpsRoutes({ service: service(), platformSecret: SECRET });
    const deploy = (body: object) => routes.request('/deploy', {
      method: 'POST', headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    expect((await deploy({ version: VERSION, allowRollback: true })).status).toBe(400);
    expect((await deploy(target)).status).toBe(200);
    await processUpdates();
    expect(JSON.parse(posts(guest)[0]!.body)).toMatchObject({ version: VERSION, expectedSha256: SHA, allowRollback: true });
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

describe('fleet probe for metal previews', () => {
  let db: PlatformDB;
  let rig: MetalWakeRig;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    rig = await createMetalWakeRig(db, {
      handle: PREVIEW, runtimeSlot: PREVIEW, provisioningClass: 'preview', status: 'running',
      clerkUserId: 'user_previewowner',
    });
  });

  afterEach(async () => {
    await rig.close();
    await destroyTestPlatformDb(db);
  });

  it('reads a running metal preview\'s version and health through the ingress', async () => {
    rig.ingress.respond = (request) => request.path === '/api/system/info'
      ? { status: 200, body: { release: { version: VERSION }, resources: { cpuCount: 2, loadAverage: [0.5] } } } : undefined;

    const probe = await probeMetalPreviewRuntime((await rig.machine())!, { platformSecret: SECRET, substrates: rig.substrates });

    expect(probe).toMatchObject({ healthy: true, runtimeVersion: VERSION, cpuCount: 2, load1: 0.5 });
    const [request] = rig.ingress.requests;
    expect(request).toMatchObject({ method: 'GET', path: '/api/system/info' });
    expect(request!.headers.authorization).toBe(`Bearer ${buildPlatformVerificationToken(PREVIEW, SECRET)}`);
  });

  it('reports a sleeping or failing metal preview unhealthy without waking it', async () => {
    rig.ingress.asleepResponses = 1;
    const asleep = await probeMetalPreviewRuntime((await rig.machine())!, { platformSecret: SECRET, substrates: rig.substrates });
    rig.ingress.respond = () => ({ status: 500, body: { error: 'boom' } });
    const failing = await probeMetalPreviewRuntime((await rig.machine())!, { platformSecret: SECRET, substrates: rig.substrates });

    expect(asleep).toEqual({ healthy: false });
    expect(failing).toMatchObject({ healthy: false });
    expect(rig.resumeCalls()).toHaveLength(0);
  });

  it('shows a metal preview\'s substrate, health and version in GET /vps/fleet, and skips free metal VMs', async () => {
    rig.ingress.respond = (request) => request.path === '/api/system/info'
      ? { status: 200, body: { release: { version: VERSION } } } : undefined;
    await insertUserMachine(db, {
      machineId: 'metal-free-owner', clerkUserId: 'user_freeowner', handle: 'freeowner', status: 'running',
      imageVersion: 'matrix-os-host-dev', provisionedAt: '2026-11-01T00:00:00.000Z', substrate: 'metal',
      generation: 1, metalHostId: 'metal-1', metalVmId: 'vm_1111111111111111111111aa', publicIPv4: null,
    });
    const service = createCustomerVpsService({
      db, config: createTestConfig({ platformSecret: SECRET }), hetzner: createMockHetznerClient(),
      systemStore: createMockCustomerVpsSystemStore(), substrates: rig.substrates,
    });
    const app = new Hono();
    app.route('/vps', createCustomerVpsRoutes({
      service, platformSecret: SECRET,
      probeMachineRuntime: createFleetRuntimeProbe({ db, platformSecret: SECRET, substrates: rig.substrates, dispatcher: new Agent() }),
    }));

    const response = await app.request('/vps/fleet', { headers: { authorization: `Bearer ${SECRET}` } });
    const { machines } = await response.json() as { machines: Array<Record<string, unknown>> };

    expect(machines.find((m) => m.handle === PREVIEW)).toMatchObject({ substrate: 'metal', healthy: true, runtimeVersion: VERSION });
    expect(machines.find((m) => m.handle === 'freeowner')).toMatchObject({ substrate: 'metal', healthy: false });
    expect(rig.ingress.requests.map((r) => r.path)).toEqual(['/api/system/info']);
  });

  it('never probes a free user\'s metal VM, so fleet polling cannot keep it awake', async () => {
    await db.executor.updateTable('user_machines').set({ provisioning_class: 'customer' })
      .where('machine_id', '=', rig.machineId).execute();

    const probe = await probeMetalPreviewRuntime((await rig.machine())!, { platformSecret: SECRET, substrates: rig.substrates });

    expect(probe).toEqual({ healthy: false });
    expect(rig.ingress.requests).toHaveLength(0);
  });
});

describe('bounded Preview AI and speech activation on a metal preview', () => {
  const MACHINE_ID = 'd109ff63-234b-4bba-8231-f38a8c3437aa';
  const OWNER = 'user_previewowner';
  const HOST_SECRET = 'h'.repeat(32);
  const PREVIEW_SECRET = 'q'.repeat(32);
  const NOW = new Date('2026-12-01T12:00:00.000Z');
  let db: PlatformDB;
  let rig: MetalWakeRig;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    rig = await createMetalWakeRig(db, {
      machineId: MACHINE_ID, handle: PREVIEW, runtimeSlot: PREVIEW, provisioningClass: 'preview', status: 'running',
      clerkUserId: OWNER, activationState: 'authorized',
    });
    await db.executor.updateTable('ai_funded_global_policy').set({ enabled: true,
      allowed_model_ids: JSON.stringify(['anthropic/claude-sonnet-5']), revision: 1,
      updated_at: NOW.toISOString() }).where('policy_id', '=', 'default').execute();
  });

  afterEach(async () => {
    await rig.close();
    await destroyTestPlatformDb(db);
  });

  function activator() {
    return createPreviewRuntimeAccessActivator({
      db, repository: createAiFundedPolicyRepository({ db, credentialHashSecret: 'c'.repeat(32), now: () => NOW }),
      config: loadPreviewRuntimeAccessConfig({ MATRIX_PREVIEW_RUNTIME_ACCESS_ENABLED: 'true',
        MATRIX_PREVIEW_RUNTIME_SECRET: PREVIEW_SECRET, PLATFORM_SECRET: HOST_SECRET }),
      hostControlSecret: HOST_SECRET, platformOrigin: 'https://app.matrix-os.com',
      speechPlatformOrigin: 'https://api.matrix-os.com',
      relayOrigin: 'https://matrix-ai-relay-production-test.a.run.app',
      substrates: rig.substrates, wait: async () => undefined, now: () => NOW,
    });
  }

  it('configures funded AI and speech through the host ingress, with no public IPv4', async () => {
    let fundedRevision = '';
    let speechRevision = '';
    rig.ingress.respond = (request) => {
      if (request.path === '/api/internal/platform-funded-ai/config') {
        if (request.method === 'POST') {
          fundedRevision = createHash('sha256').update(fundedHostActivationRevisionInput(JSON.parse(request.body))).digest('hex');
          return { status: 200, body: {} };
        }
        return { status: 200, body: { configured: true, configurationRevision: fundedRevision } };
      }
      if (request.path === '/api/internal/platform-speech/config') {
        if (request.method === 'POST') {
          const body = JSON.parse(request.body) as { machineId: string; runtimeSlot: string; origin: string; runtimeToken: string };
          speechRevision = createHash('sha256')
            .update(`${body.machineId}\0${body.runtimeSlot}\0${body.origin}\0${body.runtimeToken}`).digest('hex');
          return { status: 200, body: {} };
        }
        return { status: 200, body: { configured: true, configurationRevision: speechRevision } };
      }
      return undefined;
    };

    await expect(activator()({ ownerId: OWNER, machineId: MACHINE_ID, runtimeSlot: PREVIEW, expectedRuntimeTokenEpoch: 1 }))
      .resolves.toMatchObject({ status: 'ready', fundedAiConfigured: true, speechConfigured: true });
    const posts = rig.ingress.requests.filter((request) => request.method === 'POST');
    expect(posts.map((request) => request.path)).toEqual([
      '/api/internal/platform-funded-ai/config', '/api/internal/platform-speech/config',
    ]);
    for (const request of rig.ingress.requests) {
      expect(request.headers.authorization).toBe(`Bearer ${buildPlatformVerificationToken(PREVIEW, HOST_SECRET)}`);
    }
  });

  it('fails a sleeping metal preview instead of waking it', async () => {
    rig.ingress.asleepResponses = 1;

    await expect(activator()({ ownerId: OWNER, machineId: MACHINE_ID, runtimeSlot: PREVIEW, expectedRuntimeTokenEpoch: 1 }))
      .rejects.toThrow();
    expect(rig.resumeCalls()).toHaveLength(0);
  });
});

describe('POST /vps/preview/runtime/terminal-run (operator relay to metal previews)', () => {
  const MACHINE_ID = 'd109ff63-234b-4bba-8231-f38a8c3437bb';
  const OPERATOR = 'o'.repeat(48);
  let db: PlatformDB;
  let rig: MetalWakeRig;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    rig = await createMetalWakeRig(db, {
      machineId: MACHINE_ID, handle: PREVIEW, runtimeSlot: PREVIEW, provisioningClass: 'preview', status: 'running',
      clerkUserId: 'user_previewowner',
    });
    rig.ingress.respond = (request) => request.path === '/api/terminal/run'
      ? { status: 200, body: { exitCode: 0, timedOut: false, truncated: false, signal: null, stdout: `${VERSION}\n`, stderr: '' } }
      : undefined;
  });

  afterEach(async () => {
    await rig.close();
    await destroyTestPlatformDb(db);
  });

  function relay() {
    const app = new Hono();
    app.route('/vps', createCustomerVpsRoutes({
      service: {} as Parameters<typeof createCustomerVpsRoutes>[0]['service'],
      platformSecret: OPERATOR,
      relayPreviewTerminalRun: createPreviewTerminalRunRelay({ db, platformSecret: OPERATOR, substrates: rig.substrates }),
    }));
    return (body: unknown, authorization = `Bearer ${OPERATOR}`) => app.request('/vps/preview/runtime/terminal-run', {
      method: 'POST', headers: { authorization, 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  }

  const valid = { handle: PREVIEW, machineId: MACHINE_ID, command: ['/usr/bin/cat', '/opt/matrix/app/BUNDLE_VERSION'], timeoutMs: 10_000 };

  it('runs a bounded command on the exact metal preview through the ingress, as the platform', async () => {
    const response = await relay()(valid);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ exitCode: 0, stdout: `${VERSION}\n` });
    expect(rig.ingress.requests).toHaveLength(1);
    const [request] = rig.ingress.requests;
    expect(request).toMatchObject({ method: 'POST', path: '/api/terminal/run' });
    expect(JSON.parse(request!.body)).toEqual({ command: valid.command, timeoutMs: 10_000 });
    expect(request!.headers.authorization).toBe(`Bearer ${buildPlatformVerificationToken(PREVIEW, OPERATOR)}`);
  });

  it('requires the platform bearer', async () => {
    expect((await relay()(valid, 'Bearer wrong')).status).toBe(401);
    expect(rig.ingress.requests).toHaveLength(0);
  });

  it('rejects malformed, oversized and unbounded requests before reaching any runtime', async () => {
    const post = relay();
    for (const body of [
      { ...valid, handle: 'alice' },
      { ...valid, machineId: 'not-a-uuid' },
      { ...valid, command: [] },
      { ...valid, command: Array.from({ length: 17 }, () => 'x') },
      { ...valid, command: ['x'.repeat(4097)] },
      { ...valid, timeoutMs: 120_000 },
      { ...valid, path: '/api/other' },
      'not json',
    ]) {
      const response = await post(body);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'Invalid request' });
    }
    // Sixteen maximal arguments are schema-valid but exceed the 64 KiB body limit.
    expect((await post({ ...valid, command: Array.from({ length: 16 }, () => 'z'.repeat(4096)) })).status).toBe(413);
    expect(rig.ingress.requests).toHaveLength(0);
  });

  it('answers a generic 404 for anything but a running metal preview with this exact identity', async () => {
    const post = relay();
    expect((await post({ ...valid, machineId: 'd109ff63-234b-4bba-8231-f38a8c3437cc' })).status).toBe(404);
    expect((await post({ ...valid, handle: 'pr-4401' })).status).toBe(404);
    for (const change of [{ provisioning_class: 'customer' }, { substrate: 'vps' }, { status: 'provisioning' }]) {
      await db.executor.updateTable('user_machines').set(change as never).where('machine_id', '=', MACHINE_ID).execute();
      const response = await post(valid);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: 'Not found' });
      await db.executor.updateTable('user_machines').set({ provisioning_class: 'preview', substrate: 'metal', status: 'running' })
        .where('machine_id', '=', MACHINE_ID).execute();
    }
    expect(rig.ingress.requests).toHaveLength(0);
  });

  it('reports a sleeping or failing runtime as unavailable without waking it or echoing its answer', async () => {
    const post = relay();
    rig.ingress.asleepResponses = 1;
    const asleep = await post(valid);
    rig.ingress.respond = () => ({ status: 500, body: { error: 'internal detail /opt/matrix' } });
    const failing = await post(valid);

    for (const response of [asleep, failing]) {
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({ error: 'Runtime unavailable' });
    }
    expect(rig.resumeCalls()).toHaveLength(0);
  });
});

describe('DELETE /vps/:machineId body limit', () => {
  it('rejects an oversized body before deleting anything', async () => {
    const remove = vi.fn();
    const app = new Hono();
    app.route('/vps', createCustomerVpsRoutes({
      service: { delete: remove } as unknown as Parameters<typeof createCustomerVpsRoutes>[0]['service'],
      platformSecret: SECRET,
    }));

    const response = await app.request('/vps/d109ff63-234b-4bba-8231-f38a8c3437dd', {
      method: 'DELETE', headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' },
      body: 'x'.repeat(8192),
    });

    expect(response.status).toBe(413);
    expect(remove).not.toHaveBeenCalled();
  });
});
