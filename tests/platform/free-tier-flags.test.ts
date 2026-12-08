import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getBillingEntitlement, upsertBillingEntitlement, type PlatformDB } from '../../packages/platform/src/db.js';
import type { ServerFeatureFlags } from '../../packages/platform/src/feature-flags/server-flags.js';
import type { FreeTierConfig } from '../../packages/platform/src/free-tier/config.js';
import { buildFreeEntitlement } from '../../packages/platform/src/free-tier/free-entitlement.js';
import { addFreeTierInvite, getFreeTierInvite } from '../../packages/platform/src/free-tier/invites.js';
import { createFreeTierRuntime } from '../../packages/platform/src/free-tier/provision-free-runtime.js';
import { ensureFreeRegion } from '../../packages/platform/src/growth/regions-repository.js';
import { inviteNext } from '../../packages/platform/src/growth/holds-repository.js';
import { joinWaitlist } from '../../packages/platform/src/growth/waitlist-repository.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';

/**
 * Free plan admission behind PostHog runtime switches (ENG-608). Faults
 * detected: free compute admitted while `free-tier-enabled` is off or not yet
 * loaded, the Free offer shown while admission is closed, an admitted owner
 * locked out when admission closes, invites skipped on cold start, and a
 * deployment without a flags key changing behavior.
 */

const OWNER = 'user_flagowner';
const NOW = new Date('2026-11-27T12:00:00.000Z');
const CONFIG: FreeTierConfig = { maxRuntimes: 10, inviteRequired: true };

type FlagValues = Partial<Record<string, boolean>>;

function fakeFlags(values: FlagValues | 'cold'): ServerFeatureFlags & { evaluate: ReturnType<typeof vi.fn> } {
  return {
    configured: true,
    evaluate: vi.fn(async (flag: string) => (values === 'cold' ? undefined : values[flag])),
    onFlagChange: () => () => undefined,
    shutdown: async () => undefined,
  };
}

describe('free tier admission switches', () => {
  let db: PlatformDB;
  let provision: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb({ serializeTransactions: true }));
    // Admission is what is under test; the metal create is a stub.
    provision = vi.fn(async () => ({ error: 'unavailable' as const }));
  });

  afterEach(async () => {
    await destroyTestPlatformDb(db);
  });

  function provisioner(flags: ServerFeatureFlags | undefined, config: FreeTierConfig = CONFIG) {
    const runtime = createFreeTierRuntime({
      db, config, metal: { provision } as never, env: {}, log: () => {}, ...(flags ? { flags } : {}),
    });
    if (!runtime?.provisioner) throw new Error('free tier not composed');
    return runtime.provisioner;
  }

  async function admitted(): Promise<boolean> {
    return (await getBillingEntitlement(db, OWNER))?.source === 'free';
  }

  it('uses the configured regional capacity in the startup runtime only for the waitlist rollout', async () => {
    const regionId = 'eu-limited';
    await ensureFreeRegion(db, { id: regionId, label: 'Limited', cap: 0 });
    const env = {
      MATRIX_FLAGS: 'studio_v2,studio_v2_growth', GROWTH_DEFAULT_REGION: regionId,
      PLATFORM_SECRET: 'test-platform-signing-value', NODE_ENV: 'test',
    };
    for (const [waitlist, expected] of [[true, 'full'], [false, 'open']] as const) {
      const flags = fakeFlags({ 'free-tier-enabled': true, 'free-tier-invite-required': false, 'growth-waitlist': waitlist });
      const runtime = createFreeTierRuntime({ db, config: CONFIG, metal: { provision }, flags, env });
      expect(await runtime?.provisioner?.offerState(OWNER)).toBe(expected);
    }
    const runtime = createFreeTierRuntime({
      db, config: { ...CONFIG, inviteRequired: false }, metal: { provision }, env: { ...env, MATRIX_FLAGS: 'studio_v2' },
    });
    expect(await runtime?.provisioner?.offerState(OWNER)).toBe('open');
  });

  it.each([
    { matrixFlags: 'studio_v2,studio_v2_growth', waitlist: false, cap: 1 },
    { matrixFlags: 'studio_v2', waitlist: false, cap: 1 },
    { matrixFlags: 'studio_v2,studio_v2_growth', waitlist: false, cap: 3 },
    { matrixFlags: 'studio_v2,studio_v2_growth', waitlist: true, cap: 3 },
    { matrixFlags: 'studio_v2,studio_v2_growth', waitlist: true, cap: 3, invalidLabel: true },
  ])('protects issued places under a global ceiling of one (%j)', async ({ matrixFlags, waitlist, cap, invalidLabel }) => {
    const regionId = 'eu-limited';
    const at = new Date();
    await ensureFreeRegion(db, { id: regionId, label: 'Limited', cap });
    await joinWaitlist(db, { regionId, clerkUserId: OWNER, emailHmac: 'b'.repeat(64), useCase: 'coding', now: at });
    expect(await inviteNext(db, { regionId, count: 1, at, invitedBy: 'ops' })).toMatchObject({ kind: 'invited' });
    await addFreeTierInvite(db, { clerkUserId: 'user_other', invitedBy: 'ops' });
    const runtime = createFreeTierRuntime({
      db, config: { ...CONFIG, maxRuntimes: 1 }, metal: { provision },
      flags: fakeFlags({ 'free-tier-enabled': true, 'free-tier-invite-required': true, 'growth-waitlist': waitlist }),
      env: {
        MATRIX_FLAGS: matrixFlags, GROWTH_DEFAULT_REGION: regionId, PLATFORM_SECRET: 'test-platform-signing-value',
        ...(invalidLabel ? { GROWTH_DEFAULT_REGION_LABEL: 'a'.repeat(65) } : {}),
      },
    });
    const free = runtime?.provisioner;
    expect.soft(await free?.offerState(OWNER)).toBe('open');
    expect.soft(await free?.offerState('user_other')).toBe('full');
    expect(await free?.provision({ clerkUserId: 'user_other', handle: 'other' })).toEqual({ kind: 'busy' });
    expect((await getFreeTierInvite(db, 'user_other'))?.consumedAt).toBeNull();
    await free?.provision({ clerkUserId: OWNER, handle: 'flagowner' });
    expect(await admitted()).toBe(true);
    expect((await getFreeTierInvite(db, OWNER))?.consumedAt).toBeInstanceOf(Date);
  });

  function regionalRuntime(regionId: string, maxRuntimes: number) {
    return createFreeTierRuntime({
      db, config: { ...CONFIG, maxRuntimes }, metal: { provision },
      flags: fakeFlags({ 'free-tier-enabled': true, 'free-tier-invite-required': true, 'growth-waitlist': false }),
      env: { MATRIX_FLAGS: 'studio_v2,studio_v2_growth', GROWTH_DEFAULT_REGION: regionId, PLATFORM_SECRET: 'test-platform-signing-value' },
    })?.provisioner;
  }

  it.each([
    { localRegion: 'eu-local', seedLocal: true },
    { localRegion: 'eu-local', seedLocal: false },
    { localRegion: 'Europe!', seedLocal: false },
  ])('reserves the last global place for a holder in a different region (%j)', async ({ localRegion, seedLocal }) => {
    const at = new Date();
    const heldRegion = 'eu-remote';
    await ensureFreeRegion(db, { id: heldRegion, label: heldRegion, cap: 3 });
    if (seedLocal) await ensureFreeRegion(db, { id: localRegion, label: localRegion, cap: 3 });
    await joinWaitlist(db, { regionId: heldRegion, clerkUserId: OWNER, emailHmac: 'b'.repeat(64), useCase: 'coding', now: at });
    expect(await inviteNext(db, { regionId: heldRegion, count: 1, at, invitedBy: 'ops' })).toMatchObject({ kind: 'invited' });
    await addFreeTierInvite(db, { clerkUserId: 'user_other', invitedBy: 'ops' });
    const local = regionalRuntime(localRegion, 1);
    expect.soft(await local?.offerState('user_other')).toBe('full');
    expect(await local?.provision({ clerkUserId: 'user_other', handle: 'other' })).toEqual({ kind: 'busy' });
    expect((await getFreeTierInvite(db, 'user_other'))?.consumedAt).toBeNull();
    const remote = regionalRuntime(heldRegion, 1);
    expect(await remote?.offerState(OWNER)).toBe('open');
    await remote?.provision({ clerkUserId: OWNER, handle: 'flagowner' });
    expect(await admitted()).toBe(true);
  });

  it.each(['eu-local', 'Europe!'])('keeps a staff grant bound to its own region when another region has room (%s)', async localRegion => {
    const at = new Date();
    const heldRegion = 'eu-de';
    await ensureFreeRegion(db, { id: heldRegion, label: heldRegion, cap: 3 });
    await addFreeTierInvite(db, { clerkUserId: OWNER, invitedBy: 'ops' });
    await joinWaitlist(db, { regionId: heldRegion, clerkUserId: OWNER, emailHmac: 'b'.repeat(64), useCase: 'coding', now: at });
    expect(await inviteNext(db, { regionId: heldRegion, count: 1, at, invitedBy: 'ops' })).toMatchObject({ kind: 'invited' });
    const local = regionalRuntime(localRegion, 2);
    expect.soft(await local?.offerState(OWNER)).toBe('closed');
    expect(await local?.provision({ clerkUserId: OWNER, handle: 'flagowner' })).toEqual({ kind: 'waitlisted' });
    expect((await getFreeTierInvite(db, OWNER))?.consumedAt).toBeNull();
    await addFreeTierInvite(db, { clerkUserId: 'user_other', invitedBy: 'ops' });
    expect(await local?.offerState('user_other')).toBe('open');
    await local?.provision({ clerkUserId: 'user_other', handle: 'other' });
    expect((await getFreeTierInvite(db, 'user_other'))?.consumedAt).toBeInstanceOf(Date);
  });

  it.each([
    ['off', fakeFlags({ 'free-tier-enabled': false, 'free-tier-invite-required': true })],
    ['cold start', fakeFlags('cold')],
  ])('refuses new admission and hides the Free offer when free-tier-enabled is %s', async (_label, flags) => {
    await addFreeTierInvite(db, { clerkUserId: OWNER, invitedBy: 'ops' });
    const free = provisioner(flags);

    expect(await free.isEligible(OWNER)).toBe(false);
    expect(await free.provision({ clerkUserId: OWNER, handle: 'flagowner' })).toEqual({ kind: 'plan_unavailable' });
    expect(provision).not.toHaveBeenCalled();
    expect(await admitted()).toBe(false);
    // The invite stays unconsumed for when admission opens.
    expect((await getFreeTierInvite(db, OWNER))?.consumedAt).toBeNull();
    expect(flags.evaluate).toHaveBeenCalledWith('free-tier-enabled', { distinctId: OWNER });
  });

  it('admits an invited owner when free-tier-enabled is on', async () => {
    await addFreeTierInvite(db, { clerkUserId: OWNER, invitedBy: 'ops' });
    const free = provisioner(fakeFlags({ 'free-tier-enabled': true, 'free-tier-invite-required': true }));

    expect(await free.isEligible(OWNER)).toBe(true);
    await free.provision({ clerkUserId: OWNER, handle: 'flagowner' });
    expect(provision).toHaveBeenCalledTimes(1);
    expect(await admitted()).toBe(true);
    expect((await getFreeTierInvite(db, OWNER))?.consumedAt).toBeInstanceOf(Date);
  });

  it('keeps an already admitted owner on the free plan when admission closes', async () => {
    await upsertBillingEntitlement(db, buildFreeEntitlement(OWNER, NOW));
    const free = provisioner(fakeFlags({ 'free-tier-enabled': false }));

    expect(await free.isEligible(OWNER)).toBe(true);
    await free.provision({ clerkUserId: OWNER, handle: 'flagowner' });
    expect(provision).toHaveBeenCalledTimes(1);
  });

  it('free-tier-invite-required off admits without an invite; cold start still requires one', async () => {
    const open = provisioner(fakeFlags({ 'free-tier-enabled': true, 'free-tier-invite-required': false }));
    expect(await open.isEligible(OWNER)).toBe(true);

    // The flag is missing from the project: invites stay required even though env says open.
    const missing = provisioner(fakeFlags({ 'free-tier-enabled': true }), { ...CONFIG, inviteRequired: false });
    expect(await missing.isEligible(OWNER)).toBe(false);
    expect(await missing.provision({ clerkUserId: OWNER, handle: 'flagowner' })).toEqual({ kind: 'waitlisted' });
    expect(provision).not.toHaveBeenCalled();

    await open.provision({ clerkUserId: OWNER, handle: 'flagowner' });
    expect(provision).toHaveBeenCalledTimes(1);
    expect(await admitted()).toBe(true);
  });

  it.each([undefined, { configured: false, evaluate: async () => undefined, onFlagChange: () => () => undefined, shutdown: async () => undefined }])(
    'without a flags key, admission follows the env config (%#)', async (flags) => {
      const envOpen = provisioner(flags as ServerFeatureFlags | undefined, { ...CONFIG, inviteRequired: false });
      expect(await envOpen.isEligible(OWNER)).toBe(true);
      const envInvite = provisioner(flags as ServerFeatureFlags | undefined, CONFIG);
      expect(await envInvite.isEligible(OWNER)).toBe(false);

      await envOpen.provision({ clerkUserId: OWNER, handle: 'flagowner' });
      expect(provision).toHaveBeenCalledTimes(1);
      expect(await admitted()).toBe(true);
    },
  );
});
