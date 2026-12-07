import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostdCapacityResponse, HostdCreateVmRequest } from '@matrix-os/contracts';
import type { BillingEntitlement } from '../../packages/platform/src/billing.js';
import { hashRegistrationToken } from '../../packages/platform/src/customer-vps-auth.js';
import { loadCustomerVpsCloudInitTemplate } from '../../packages/platform/src/customer-vps-cloud-init.js';
import {
  getBillingEntitlement,
  promoteHostBundleChannel,
  upsertBillingEntitlement,
  upsertHostBundleRelease,
  type PlatformDB,
} from '../../packages/platform/src/db.js';
import type { ServerFeatureFlags } from '../../packages/platform/src/feature-flags/server-flags.js';
import { buildFreeEntitlement } from '../../packages/platform/src/free-tier/free-entitlement.js';
import { addFreeTierInvite, FREE_ADMISSION_ABANDONED_AFTER_MS } from '../../packages/platform/src/free-tier/invites.js';
import { createFreeRuntimeProvisioner, createFreeTierRuntime } from '../../packages/platform/src/free-tier/provision-free-runtime.js';
import { createFreeTierTelemetry, type FreeTierTelemetry } from '../../packages/platform/src/free-tier/telemetry.js';
import { createFreeTierSwitches } from '../../packages/platform/src/free-tier/switches.js';
import { HostdError, type HostdClient } from '../../packages/platform/src/substrates/hostd-client.js';
import { createMetalHostsRepository } from '../../packages/platform/src/substrates/metal-hosts-repository.js';
import { createMetalProvisioner, type MetalBuildLifecycle } from '../../packages/platform/src/substrates/metal-provisioner.js';
import { createTestConfig } from './customer-vps-service-test-helper.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';

/**
 * Free plan analytics and durability (ENG-520). Faults detected: an admission,
 * refusal or build that leaves no PostHog event; an event without the owner as
 * distinct id or with the wrong reason; a repeat request reported as a second
 * admission; a refusal with no Postgres record (or one row per retry); the
 * Clerk metadata sync started inside the admission transaction; and telemetry
 * or the refusal record breaking admission when it fails.
 */

const OWNER = 'user_freeowner';
const NOW = new Date('2026-11-21T12:00:00.000Z');
const BUNDLE_VERSION = 'matrix-os-host-2026.11.20-1';

function fakeHostd(createVm?: (spec: HostdCreateVmRequest) => Promise<{ id: string; privateIPv4: string }>) {
  const capacity = vi.fn(async (): Promise<HostdCapacityResponse> => ({
    memoryAvailableMiB: 60_000, poolFreeBytes: 1024 * 1024 ** 3, runningVms: 0, suspendedVms: 0, thinPool: { dataPercent: 20, metadataPercent: 5 },
  }));
  let count = 0;
  const create = vi.fn(createVm ?? (async () => {
    count += 1;
    return { id: `vm_0123456789abcdef0123456${count}`, privateIPv4: `10.77.0.${count}` };
  }));
  const unused = async () => { throw new Error('unexpected hostd call'); };
  return {
    client: { capacity, createVm: create, listVms: unused, destroy: unused, getVm: unused, resume: unused, suspend: unused, stop: unused, setPolicy: unused } as unknown as HostdClient,
    createVm: create,
  };
}

function recordingTelemetry() {
  const calls: Array<[keyof FreeTierTelemetry, unknown]> = [];
  const telemetry = new Proxy({} as FreeTierTelemetry, {
    get: (_target, name: keyof FreeTierTelemetry) => (input: unknown) => { calls.push([name, input]); },
  });
  return { telemetry, calls, of: (name: keyof FreeTierTelemetry) => calls.filter(([n]) => n === name).map(([, input]) => input) };
}

function paidEntitlement(): BillingEntitlement {
  return {
    ...buildFreeEntitlement(OWNER, NOW), source: 'stripe', planSlug: 'matrix_starter', status: 'active',
    defaultServerType: 'cpx22', allowedServerTypes: ['cpx22'], stripeSubscriptionId: 'sub_1', stripePriceId: 'price_1',
  };
}

describe('free plan admission telemetry and refusal records', () => {
  let db: PlatformDB;
  let template: string;
  let clock: Date;
  let seq: number;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb({ serializeTransactions: true }));
    await upsertHostBundleRelease(db, {
      version: BUNDLE_VERSION, gitCommit: '1234567', buildTime: NOW.toISOString(),
      bundleKey: `system-bundles/${BUNDLE_VERSION}/matrix-host-bundle.tar.gz`, checksumKey: null,
      sha256: 'c'.repeat(64), size: 100, createdAt: NOW.toISOString(),
    });
    await promoteHostBundleChannel(db, 'stable', BUNDLE_VERSION, NOW.toISOString());
    await createMetalHostsRepository(db.kysely).upsert({
      id: 'host-a', name: 'host-a', apiUrl: 'https://host-a.metal.example.test:8443', ingressHost: 'host-a.metal.example.test',
      status: 'active', memoryCapacityMib: 131072, admissionCeilingMib: 114688,
    });
    template = await loadCustomerVpsCloudInitTemplate();
    clock = NOW;
    seq = 0;
  });

  afterEach(async () => {
    await destroyTestPlatformDb(db);
  });

  function metal(hostd = fakeHostd(), lifecycle?: MetalBuildLifecycle) {
    return createMetalProvisioner({
      db, hosts: createMetalHostsRepository(db.kysely), clientFor: () => hostd.client, goldenVersion: BUNDLE_VERSION,
      config: createTestConfig(), cloudInitTemplate: template, now: () => clock, sleep: async () => undefined,
      machineIdFactory: () => `6a0c4f8e-3b1d-4f2a-9c7e-1d2b3c4d5e${String(++seq).padStart(2, '0')}`,
      tokenFactory: () => ({ token: 'registration-token', hash: hashRegistrationToken('registration-token'), expiresAt: '2026-11-21T13:00:00.000Z' }),
      postgresPasswordFactory: () => 'postgres-secret', log: () => {},
      ...(lifecycle ? { lifecycle } : {}),
    });
  }

  function provisioner(options: {
    telemetry?: FreeTierTelemetry;
    planSync?: { schedule: (owner: string) => void };
    maxRuntimes?: number;
    flags?: ServerFeatureFlags;
    lifecycle?: MetalBuildLifecycle;
    hostd?: ReturnType<typeof fakeHostd>;
  } = {}) {
    const config = { maxRuntimes: options.maxRuntimes ?? 10, inviteRequired: true };
    return createFreeRuntimeProvisioner({
      db, config, metal: metal(options.hostd, options.lifecycle), env: {}, now: () => clock,
      ...(options.flags ? { switches: createFreeTierSwitches(options.flags, config) } : {}),
      ...(options.telemetry ? { telemetry: options.telemetry } : {}),
      ...(options.planSync ? { planSync: options.planSync } : {}),
    });
  }

  async function refusals() {
    return db.executor.selectFrom('free_tier_admission_refusals').selectAll().orderBy('reason').execute();
  }

  it('reports a new admission once, with the owner as distinct id, and syncs the plan after the commit', async () => {
    await addFreeTierInvite(db, { clerkUserId: OWNER, invitedBy: 'ops' });
    const { telemetry, of } = recordingTelemetry();
    const committed: Array<string | undefined> = [];
    const pending: Promise<void>[] = [];
    // With a size-one pool, a read issued while the admission transaction is open would never resolve.
    const planSync = { schedule: vi.fn((owner: string) => {
      pending.push(getBillingEntitlement(db, owner).then((row) => { committed.push(row?.source); }));
    }) };
    const free = provisioner({ telemetry, planSync });

    expect((await free.provision({ clerkUserId: OWNER, handle: 'freeowner', source: 'journey' })).kind).toBe('created');
    expect((await free.provision({ clerkUserId: OWNER, handle: 'freeowner' })).kind).toBe('existing');
    await Promise.all(pending);

    expect(of('admitted')).toEqual([{ clerkUserId: OWNER, admittedAt: NOW, source: 'journey', inviteRequired: true }]);
    // Once after admission commits, once after the runtime row commits (so Clerk gets the substrate).
    expect(planSync.schedule).toHaveBeenCalledTimes(2);
    expect(committed).toEqual(['free', 'free']);
    expect(of('refused')).toEqual([]);
    expect(await refusals()).toEqual([]);
  });

  it('a retry after a failed build is not a second admission', async () => {
    await addFreeTierInvite(db, { clerkUserId: OWNER, invitedBy: 'ops' });
    const { telemetry, of } = recordingTelemetry();
    const failing = fakeHostd(async () => { throw new HostdError('hostd_unavailable', 'down'); });
    expect((await provisioner({ telemetry, hostd: failing }).provision({ clerkUserId: OWNER, handle: 'freeowner' })).kind)
      .toBe('provisioning_unavailable');
    clock = new Date(NOW.getTime() + 60_000);
    expect((await provisioner({ telemetry }).provision({ clerkUserId: OWNER, handle: 'freeowner' })).kind).toBe('created');
    expect(of('admitted')).toHaveLength(1);
  });

  it.each([
    ['invite_required', async () => undefined, {}],
    ['capacity_full', async (d: PlatformDB) => {
      await addFreeTierInvite(d, { clerkUserId: OWNER, invitedBy: 'ops' });
      await upsertBillingEntitlement(d, buildFreeEntitlement('user_other', NOW));
    }, { maxRuntimes: 1 }],
    ['paid_plan_active', async (d: PlatformDB) => { await upsertBillingEntitlement(d, paidEntitlement()); }, {}],
    ['admission_closed', async (d: PlatformDB) => { await addFreeTierInvite(d, { clerkUserId: OWNER, invitedBy: 'ops' }); }, {
      flags: { configured: true, evaluate: async () => false, onFlagChange: () => () => undefined, shutdown: async () => undefined },
    }],
  ] as const)('reports and stores a %s refusal, one row per owner, reason and hour', async (reason, seed, options) => {
    await seed(db);
    const { telemetry, of } = recordingTelemetry();
    const free = provisioner({ telemetry, ...options });

    const first = await free.provision({ clerkUserId: OWNER, handle: 'freeowner', source: 'implicit' });
    clock = new Date(NOW.getTime() + 60_000);
    await free.provision({ clerkUserId: OWNER, handle: 'freeowner', source: 'implicit' });

    expect(first.kind).not.toBe('created');
    expect(of('refused')).toEqual([
      { clerkUserId: OWNER, reason, source: 'implicit' },
      { clerkUserId: OWNER, reason, source: 'implicit' },
    ]);
    const rows = await refusals();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ clerk_user_id: OWNER, reason, attempts: 2 });
    expect(new Date(rows[0]!.hour_start).toISOString()).toBe('2026-11-21T12:00:00.000Z');
    expect(new Date(rows[0]!.last_at).toISOString()).toBe('2026-11-21T12:01:00.000Z');
    expect(of('admitted')).toEqual([]);
  });

  // ENG-735: a returning owner's ceiling check runs in the metal claim
  // transaction; its refusal must still be recorded and reported.
  it('reports and stores a capacity_full refusal for a returning owner refused when the build claims its slot', async () => {
    const abandoned = new Date(NOW.getTime() - FREE_ADMISSION_ABANDONED_AFTER_MS - 60_000);
    await upsertBillingEntitlement(db, buildFreeEntitlement(OWNER, abandoned));
    await upsertBillingEntitlement(db, buildFreeEntitlement('user_other', NOW));
    const { telemetry, of } = recordingTelemetry();

    const outcome = await provisioner({ telemetry, maxRuntimes: 1 }).provision({ clerkUserId: OWNER, handle: 'freeowner', source: 'journey' });

    expect(outcome.kind).toBe('busy');
    expect(of('refused')).toEqual([{ clerkUserId: OWNER, reason: 'capacity_full', source: 'journey' }]);
    expect(await refusals()).toMatchObject([{ clerk_user_id: OWNER, reason: 'capacity_full', attempts: 1 }]);
  });

  it('does not report a host that has no room as a free plan refusal', async () => {
    await addFreeTierInvite(db, { clerkUserId: OWNER, invitedBy: 'ops' });
    const { telemetry, of } = recordingTelemetry();
    const full = fakeHostd(async () => { throw new HostdError('pool_full'); });

    expect((await provisioner({ telemetry, hostd: full }).provision({ clerkUserId: OWNER, handle: 'freeowner' })).kind).toBe('busy');
    expect(of('refused')).toEqual([]);
    expect(await refusals()).toEqual([]);
  });

  it('a new hour starts a new refusal row', async () => {
    const free = provisioner();
    await free.provision({ clerkUserId: OWNER, handle: 'freeowner' });
    clock = new Date(NOW.getTime() + 3_600_000);
    await free.provision({ clerkUserId: OWNER, handle: 'freeowner' });
    expect((await refusals()).map((row) => row.attempts)).toEqual([1, 1]);
  });

  it('admits normally when the PostHog capture throws', async () => {
    await addFreeTierInvite(db, { clerkUserId: OWNER, invitedBy: 'ops' });
    const log = vi.fn();
    const telemetry = createFreeTierTelemetry(() => { throw new Error('posthog down'); }, log);
    const schedule = vi.fn(() => { throw new Error('sync broken'); });

    expect((await provisioner({ telemetry, planSync: { schedule } }).provision({ clerkUserId: OWNER, handle: 'freeowner' })).kind)
      .toBe('created');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('free_plan_admitted'));
  });

  it('still answers a refusal when its Postgres record cannot be written', async () => {
    await db.executor.schema.dropTable('free_tier_admission_refusals').execute();
    const { telemetry, of } = recordingTelemetry();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await provisioner({ telemetry }).provision({ clerkUserId: OWNER, handle: 'freeowner' })).kind).toBe('waitlisted');
    expect(of('refused')).toHaveLength(1);
    expect(error).toHaveBeenCalledWith('[free-tier] refused admission record failed:', expect.any(String));
    error.mockRestore();
  });

  it('reports the build start and its attempt from the metal claim, and a failed create', async () => {
    await addFreeTierInvite(db, { clerkUserId: OWNER, invitedBy: 'ops' });
    const lifecycle = { buildStarted: vi.fn(), buildFailed: vi.fn() };
    const failing = fakeHostd(async () => { throw new HostdError('hostd_unavailable', 'down'); });
    await provisioner({ lifecycle, hostd: failing }).provision({ clerkUserId: OWNER, handle: 'freeowner' });
    clock = new Date(NOW.getTime() + 60_000);
    await provisioner({ lifecycle }).provision({ clerkUserId: OWNER, handle: 'freeowner' });

    expect(lifecycle.buildStarted.mock.calls.map(([input]) => input)).toEqual([
      { clerkUserId: OWNER, machineId: expect.stringMatching(/01$/), tier: 'free', attempt: 1 },
      { clerkUserId: OWNER, machineId: expect.stringMatching(/02$/), tier: 'free', attempt: 2 },
    ]);
    expect(lifecycle.buildFailed).toHaveBeenCalledExactlyOnceWith({
      clerkUserId: OWNER, machineId: expect.stringMatching(/01$/), failureCode: 'provider_unavailable',
    });
  });

  it('reports a build failed when its registration window closes', async () => {
    await addFreeTierInvite(db, { clerkUserId: OWNER, invitedBy: 'ops' });
    const lifecycle = { buildFailed: vi.fn() };
    const free = provisioner({ lifecycle });
    await free.provision({ clerkUserId: OWNER, handle: 'freeowner' });
    clock = new Date('2026-11-21T14:00:00.000Z');
    await free.provision({ clerkUserId: OWNER, handle: 'freeowner' });
    expect(lifecycle.buildFailed).toHaveBeenCalledExactlyOnceWith({
      clerkUserId: OWNER, machineId: expect.stringMatching(/01$/), failureCode: 'registration_timeout',
    });
  });

  it('a throwing lifecycle hook does not fail the build', async () => {
    await addFreeTierInvite(db, { clerkUserId: OWNER, invitedBy: 'ops' });
    const lifecycle = { buildStarted: () => { throw new Error('hook'); } };
    expect((await provisioner({ lifecycle }).provision({ clerkUserId: OWNER, handle: 'freeowner' })).kind).toBe('created');
  });

  it('passes telemetry and plan sync through the startup composition', async () => {
    await addFreeTierInvite(db, { clerkUserId: OWNER, invitedBy: 'ops' });
    const { telemetry, of } = recordingTelemetry();
    const planSync = { schedule: vi.fn() };
    const runtime = createFreeTierRuntime({
      db, config: { maxRuntimes: 10, inviteRequired: true }, metal: metal(), env: {}, log: () => {}, telemetry, planSync,
    });
    await runtime?.provisioner?.provision({ clerkUserId: OWNER, handle: 'freeowner' });
    expect(of('admitted')).toHaveLength(1);
    expect(planSync.schedule).toHaveBeenCalledWith(OWNER);
  });

  it('records and reports nothing for an owner whose account deletion is pending', async () => {
    const secret = 'deletion-test-secret'.repeat(2);
    const env = { ACCOUNT_DELETION_SECRET: secret };
    const { AccountDeletionRepository } = await import('../../packages/platform/src/account-deletion/repository.js');
    await new AccountDeletionRepository(db.kysely, { secret, now: () => NOW }).accept({ clerkUserId: OWNER, appleTokens: [] }, false);
    const { telemetry, of } = recordingTelemetry();
    const free = createFreeRuntimeProvisioner({ db, config: { maxRuntimes: 10, inviteRequired: true }, metal: metal(), env, now: () => clock, telemetry });
    // A refusal row written now would outlive the erasure that deletion runs later.
    const { recordFreeAdmissionRefusal } = await import('../../packages/platform/src/free-tier/admission-refusals.js');
    expect(await recordFreeAdmissionRefusal(db, { clerkUserId: OWNER, reason: 'invite_required', at: NOW }, env)).toBe(false);
    await free.provision({ clerkUserId: OWNER, handle: 'freeowner' });
    expect(await refusals()).toEqual([]);
    expect(of('refused')).toEqual([]);
  });

  it('ends a started build with a failure when no host has capacity', async () => {
    await addFreeTierInvite(db, { clerkUserId: OWNER, invitedBy: 'ops' });
    const lifecycle = { buildStarted: vi.fn(), buildFailed: vi.fn() };
    const full = fakeHostd(async () => { throw new HostdError('capacity'); });
    expect((await provisioner({ lifecycle, hostd: full }).provision({ clerkUserId: OWNER, handle: 'freeowner' })).kind).toBe('busy');
    expect(lifecycle.buildStarted).toHaveBeenCalledTimes(1);
    expect(lifecycle.buildFailed).toHaveBeenCalledExactlyOnceWith({
      clerkUserId: OWNER, machineId: expect.stringMatching(/01$/), failureCode: 'host_capacity_full',
    });
  });
});

describe('free plan telemetry events', () => {
  it('sends each event with the owner as distinct id, product facts only, and the plan as person properties', () => {
    const capture = vi.fn();
    const t = createFreeTierTelemetry(capture);
    t.admitted({ clerkUserId: OWNER, admittedAt: NOW, source: 'explicit', inviteRequired: false });
    t.refused({ clerkUserId: OWNER, reason: 'capacity_full', source: 'implicit' });
    t.buildStarted({ clerkUserId: OWNER, machineId: 'm1', attempt: 1 });
    t.ready({ clerkUserId: OWNER, machineId: 'm1', buildDurationMs: 61_234.6 });
    t.failed({ clerkUserId: OWNER, machineId: 'm1', failureCode: 'registration_timeout' });
    t.slept({ clerkUserId: OWNER, machineId: 'm1', reason: 'idle' });
    t.woke({ clerkUserId: OWNER, machineId: 'm1', trigger: 'scheduled', wakeDurationMs: -5 });
    t.allowanceExhausted({ clerkUserId: OWNER, window: 'monthly' });

    const person = { matrix_plan: 'matrix_free', matrix_substrate: 'metal' };
    expect(capture.mock.calls.map(([input]) => input)).toEqual([
      { event: 'free_plan_admitted', distinctId: OWNER, properties: { request_source: 'explicit', invite_required: false },
        set: { ...person, matrix_plan_status: 'active' }, setOnce: { free_admitted_at: NOW.toISOString() } },
      { event: 'free_admission_refused', distinctId: OWNER, properties: { reason: 'capacity_full', request_source: 'implicit' } },
      { event: 'free_runtime_build_started', distinctId: OWNER, properties: { machine_id: 'm1', attempt: 1 }, set: person },
      { event: 'free_runtime_ready', distinctId: OWNER, properties: { machine_id: 'm1', build_duration_ms: 61_235 }, set: person },
      { event: 'free_runtime_failed', distinctId: OWNER, properties: { failure_code: 'registration_timeout', machine_id: 'm1' }, set: person },
      { event: 'free_runtime_slept', distinctId: OWNER, properties: { machine_id: 'm1', reason: 'idle' }, set: person },
      { event: 'free_runtime_woke', distinctId: OWNER, properties: { machine_id: 'm1', trigger: 'scheduled', wake_duration_ms: 0 }, set: person },
      { event: 'free_ai_allowance_exhausted', distinctId: OWNER, properties: { window: 'monthly' }, set: person },
    ]);
  });

  it('is a no-op without a capture sink', () => {
    expect(() => createFreeTierTelemetry(undefined).admitted({ clerkUserId: OWNER, admittedAt: NOW, source: 'explicit', inviteRequired: true }))
      .not.toThrow();
  });
});
