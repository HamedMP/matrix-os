import { sql } from 'kysely';
import { withAccountDeletionOwnerLock } from '../account-deletion/admission.js';
import {
  getActiveUserMachineByClerkId,
  type PlatformDB,
} from '../db.js';
import { abandonExpiredUnattachedCheckout, unattachedCheckoutExpiryCutoff } from '../database/checkout-attempts.js';
import { getActivePrebillingIntent } from '../prebilling-provisioning-store.js';
import type { MetalProvisioner } from '../substrates/metal-provisioner.js';
import type { ServerFeatureFlags } from '../feature-flags/server-flags.js';
import type { FreeTierConfig } from './config.js';
import { buildFreeEntitlement, FREE_RUNTIME_SLOT } from './free-entitlement.js';
import {
  FreeEntitlementReplacementRefused,
  hasOtherLiveRuntime,
  paidRightsEnded,
  storedEntitlementEnded,
  writeFreeEntitlement,
} from './former-paid-owner.js';
import { recordFreeAdmissionRefusal } from './admission-refusals.js';
import { countFreeOwners, countsAsFreeOwner } from './invites.js';
import { consumeAdmissionInvite, readAdmissionInvite } from './admission-invite.js';
import { configuredGrowthCapacity } from './growth-capacity.js';
import { createFreeTierSwitches, type FreeTierSwitches } from './switches.js';
import type { FreeAdmissionRefusalReason, FreeRequestSource, FreeTierTelemetry } from './telemetry.js';
import type { OwnerPlanSync } from '../owner-plan-identity.js';

/**
 * Admits an owner to the free plan and provisions their free metal runtime
 * (spec 2691, ENG-520). Ported from PR #3414's container provisioner; the
 * container provider and owner database are replaced by `MetalProvisioner`.
 *
 * Admission and provisioning are two steps:
 * 1. Under the owner's account-deletion and billing locks, one transaction
 *    checks the slot, the stored entitlement, the invite and the global
 *    ceiling, redeems the invite and stores the free entitlement. The stored
 *    free entitlement is the record of admission: a later request skips the
 *    invite, so a failed metal create never strands an owner whose single
 *    invite is already used. It also skips the ceiling while the owner still
 *    counts (a live or pending computer); an abandoned or exhausted owner
 *    waits for a free place like a new one (ENG-735).
 * 2. `MetalProvisioner.provision` places, records and creates the VM. It is
 *    idempotent through the active-runtime unique index: a repeat or
 *    concurrent request returns the runtime already in the slot.
 *
 * The ceiling holds because every admission counts and inserts under one
 * transaction-scoped advisory lock.
 *
 * A former paid owner may take the free plan once every paid right has ended
 * (ENG-520 P7, ported from PR #3437): their stored entitlement is an ended
 * Stripe one, no subscription or override still grants anything, and they
 * hold no other live runtime. The free entitlement then replaces the ended
 * row in one guarded statement, and a later live subscription still wins.
 */

export interface FreeRuntimeRecord {
  machineId: string;
  handle: string;
  runtimeSlot: string;
  status: string;
}

export type FreeProvisionOutcome =
  | { kind: 'created' | 'existing'; runtime: FreeRuntimeRecord }
  | { kind: 'waitlisted' }
  | { kind: 'busy' }
  | { kind: 'runtime_exists' }
  | { kind: 'plan_unavailable' }
  | { kind: 'deletion_pending' }
  | { kind: 'checkout_pending' }
  | { kind: 'throttled' }
  | { kind: 'retry_exhausted' }
  | { kind: 'support_required' }
  | { kind: 'provisioning_unavailable' };

export interface FreeRuntimeProvisionerDeps {
  db: PlatformDB;
  config: FreeTierConfig;
  metal: Pick<MetalProvisioner, 'provision'> & Partial<Pick<MetalProvisioner, 'failExpiredProvisioning'>>;
  /** PostHog runtime switches (ENG-608); without them, admission follows the env config alone. */
  switches?: FreeTierSwitches;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  /**
   * Runs after admission commits, outside its transaction (ENG-520 launch
   * guard: expire the owner's open paid Checkout sessions). Failures are
   * logged; the free owner billing sweep retries.
   */
  afterAdmitted?: (clerkUserId: string) => Promise<unknown>;
  /** Free plan PostHog events (ENG-520); fire-and-forget, never fails a request. */
  telemetry?: FreeTierTelemetry;
  /** Writes the owner's plan to Clerk metadata after a new admission commits (ENG-520). */
  planSync?: Pick<OwnerPlanSync, 'schedule'>;
  /**
   * WS-16's capacity gate (2793 R-WL, decision D6), structural so this file
   * imports no WS-16 code. Asked right after the capacity lock is taken, in
   * the same transaction; `busy` refuses as the global ceiling does. Absent
   * keeps today's behaviour.
   */
  capacity?: FreeCapacityPort;
}

export interface FreeCapacityPort {
  releaseInviteHolds(trx: PlatformDB, clerkUserId: string, growthInviteId: string | null, at: Date): Promise<void>;
  reservation(db: PlatformDB, input: { clerkUserId: string; at: Date }): Promise<'live' | 'none' | 'invalid'>;
  redeemReservation(trx: PlatformDB, input: { clerkUserId: string; at: Date }): Promise<'redeemed' | 'none' | 'invalid'>;
  admit(trx: PlatformDB, input: { clerkUserId: string; at: Date }): Promise<'ok' | 'busy'>;
  /**
   * The same decision for the Free offer (`GET /billing/offers`), asked
   * outside any transaction: it must take no lock and write nothing. Advisory;
   * `admit` still decides under the capacity lock.
   */
  peek(db: PlatformDB, input: { clerkUserId: string; at: Date }): Promise<'ok' | 'busy'>;
}

const CAPACITY_LOCK_KEY = 'matrix:free-tier:runtime-capacity';

type RefusalKind = 'waitlisted' | 'busy' | 'runtime_exists' | 'plan_unavailable' | 'checkout_pending';

type Admission =
  | { kind: 'admitted'; newly?: { at: Date; inviteRequired: boolean } }
  | { kind: 'existing'; runtime: FreeRuntimeRecord }
  | { kind: 'deletion_pending' }
  | { kind: RefusalKind; reason?: FreeAdmissionRefusalReason };

/** The recorded reason for each refusal; `plan_unavailable` names its cause where admission knows it. */
const REFUSAL_REASON: Record<RefusalKind, FreeAdmissionRefusalReason> = {
  waitlisted: 'invite_required',
  busy: 'capacity_full',
  runtime_exists: 'runtime_exists',
  plan_unavailable: 'paid_plan_active',
  checkout_pending: 'checkout_pending',
};

/**
 * Check creating claims that can still yield a session, all open attempts,
 * paid attempts without a later subscription event, and prebilling intents.
 * Attempts count in every slot: a paid checkout for a second computer that
 * survived the owner joining free would charge a free owner (ENG-520 launch
 * guard). Prebilling intents exist only for the free slot.
 */
async function paidCheckoutPending(db: PlatformDB, clerkUserId: string, at: Date): Promise<boolean> {
  const attempt = await db.executor.selectFrom('billing_checkout_attempts as a').select('a.id')
    .where('a.clerk_user_id', '=', clerkUserId)
    .where((eb) => eb.or([
      eb('a.status', '=', 'open'),
      eb.and([
        eb('a.status', '=', 'creating'),
        eb.or([
          eb('a.stripe_session_id', 'is not', null),
          eb('a.created_at', '>=', unattachedCheckoutExpiryCutoff(at)),
        ]),
      ]),
      eb.and([
        eb('a.status', '=', 'paid'),
        eb.not(eb.exists(eb.selectFrom('billing_subscriptions as s').select(sql<number>`1`.as('one'))
          .whereRef('s.clerk_user_id', '=', 'a.clerk_user_id').whereRef('s.runtime_slot', '=', 'a.runtime_slot')
          .where(sql<boolean>`s.latest_event_created_at::timestamptz >= a.created_at::timestamptz`))),
      ]),
    ]))
    .limit(1).executeTakeFirst();
  if (attempt) return true;
  return Boolean(await getActivePrebillingIntent(db, clerkUserId, FREE_RUNTIME_SLOT));
}

/** Every admission counts and claims a slot under this transaction-scoped lock. */
async function takeCapacityLock(trx: PlatformDB): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${CAPACITY_LOCK_KEY}, 0))`.execute(trx.executor);
}

function toRecord(machine: { machineId: string; handle: string; runtimeSlot: string; status: string }): FreeRuntimeRecord {
  return { machineId: machine.machineId, handle: machine.handle, runtimeSlot: machine.runtimeSlot, status: machine.status };
}

export function createFreeRuntimeProvisioner(deps: FreeRuntimeProvisionerDeps) {
  const { db, config } = deps;
  const now = deps.now ?? (() => new Date());
  const switches = deps.switches ?? createFreeTierSwitches(undefined, config);

  async function admit(clerkUserId: string): Promise<Admission> {
    // Local flag evaluation, read before the locks; an admitted owner is not affected by either.
    const [admissionOpen, inviteRequired] = await Promise.all([
      switches.admissionOpen(clerkUserId), switches.inviteRequired(clerkUserId),
    ]);
    return withAccountDeletionOwnerLock(db, clerkUserId, async (trx, admission): Promise<Admission> => {
      if (!admission.newWorkAllowed) return { kind: 'deletion_pending' };
      const current = await getActiveUserMachineByClerkId(trx, clerkUserId, FREE_RUNTIME_SLOT);
      if (current && current.substrate !== 'metal') return { kind: 'runtime_exists' };
      const at = now();
      const atIso = at.toISOString();
      const entitlement = await trx.executor.selectFrom('billing_entitlements').select('source')
        .where('clerk_user_id', '=', clerkUserId).executeTakeFirst();
      const free = entitlement?.source === 'free';
      // A stored paid entitlement blocks the free plan until every paid right in it has ended.
      if (entitlement && !free && !await storedEntitlementEnded(trx, clerkUserId, atIso)) {
        return { kind: 'plan_unavailable' };
      }
      if (current && current.status !== 'failed') {
        // A metal runtime without a free entitlement is a paid or operator runtime, not this plan's.
        return free ? { kind: 'existing', runtime: toRecord(current) } : { kind: 'runtime_exists' };
      }
      if (await hasOtherLiveRuntime(trx, clerkUserId)) return { kind: 'runtime_exists' };
      if (!await paidRightsEnded(trx, clerkUserId, atIso)) return { kind: 'plan_unavailable' };
      // Checked under the billing owner lock, which checkout creation also takes.
      await abandonExpiredUnattachedCheckout(trx, clerkUserId, FREE_RUNTIME_SLOT, at);
      if (await paidCheckoutPending(trx, clerkUserId, at)) return { kind: 'checkout_pending' };
      // Already admitted: the invite was redeemed. The ceiling is checked again
      // when the build claims its slot (see claimFreeSlot).
      if (free) return { kind: 'admitted' };
      // `free-tier-enabled` off: no new admissions; the caller answers as it does for any non-free owner.
      if (!admissionOpen) return { kind: 'plan_unavailable', reason: 'admission_closed' };
      await takeCapacityLock(trx);
      const admissionAt = now();
      const invite = await readAdmissionInvite(trx, clerkUserId, admissionAt, deps.capacity);
      if (invite === 'invalid' || (inviteRequired && invite === 'none')) return { kind: 'waitlisted' };
      if (invite !== 'reserved' && deps.capacity && await deps.capacity.admit(trx, { clerkUserId, at: admissionAt }) === 'busy') return { kind: 'busy' };
      if (await countFreeOwners(trx, admissionAt, config.maxProvisionAttempts) >= config.maxRuntimes) return { kind: 'busy' };
      // Redemption is the last check: every return above leaves the invite unconsumed.
      if (!await consumeAdmissionInvite(trx, clerkUserId, admissionAt, invite, inviteRequired, deps.capacity)) {
        return { kind: 'waitlisted' };
      }
      // Inserts, or replaces an ended paid row; a row that stopped being replaceable throws and rolls back.
      await writeFreeEntitlement(trx, buildFreeEntitlement(clerkUserId, admissionAt));
      return { kind: 'admitted', newly: { at: admissionAt, inviteRequired } };
    }, deps.env);
  }

  /**
   * Runs in the metal claim transaction, before the runtime row is written
   * (ENG-735). An owner who still counts (a live or pending computer, see
   * countFreeOwners) keeps their place. One who stopped counting (abandoned,
   * or builds exhausted) takes a place under the ceiling again; the new row is
   * written under the same lock, so concurrent returning owners cannot
   * overfill it.
   */
  async function claimFreeSlot(trx: PlatformDB, clerkUserId: string): Promise<'busy' | null> {
    await takeCapacityLock(trx);
    const at = now();
    if (await countsAsFreeOwner(trx, clerkUserId, at, config.maxProvisionAttempts)) return null;
    const invite = await readAdmissionInvite(trx, clerkUserId, at, deps.capacity);
    if (invite !== 'reserved' && deps.capacity && await deps.capacity.admit(trx, { clerkUserId, at }) === 'busy') return 'busy';
    if (await countFreeOwners(trx, at, config.maxProvisionAttempts) >= config.maxRuntimes) return 'busy';
    return await consumeAdmissionInvite(trx, clerkUserId, at, invite, false, deps.capacity) ? null : 'busy';
  }

  async function reconcileExpired(clerkUserId: string): Promise<void> {
    if (!deps.metal.failExpiredProvisioning) return;
    try {
      await deps.metal.failExpiredProvisioning(clerkUserId, FREE_RUNTIME_SLOT);
    } catch (error: unknown) {
      // Admission still answers from current state; the maintenance pass or the next request retries.
      console.error('[free-tier] expired build reconciliation failed:', error instanceof Error ? error.name : 'unknown');
    }
  }

  async function runAfterAdmitted(clerkUserId: string): Promise<void> {
    if (!deps.afterAdmitted) return;
    try {
      await deps.afterAdmitted(clerkUserId);
    } catch (error: unknown) {
      console.error('[free-tier] post-admission checkout expiry failed:', error instanceof Error ? error.name : 'unknown');
    }
  }

  /** After the admission transaction: records and reports a refusal; failures are logged, never thrown. */
  async function reportRefusal(clerkUserId: string, kind: RefusalKind, reason: FreeAdmissionRefusalReason | undefined, source: FreeRequestSource): Promise<void> {
    const recorded = reason ?? REFUSAL_REASON[kind];
    try {
      // False once account deletion is pending: nothing about that owner is recorded or reported.
      if (!await recordFreeAdmissionRefusal(db, { clerkUserId, reason: recorded, at: now() }, deps.env)) return;
    } catch (error: unknown) {
      console.error('[free-tier] refused admission record failed:', error instanceof Error ? error.name : 'unknown');
    }
    deps.telemetry?.refused({ clerkUserId, reason: recorded, source });
  }

  function schedulePlanSync(clerkUserId: string): void {
    try {
      deps.planSync?.schedule(clerkUserId);
    } catch (error: unknown) {
      console.error('[free-tier] plan metadata sync scheduling failed:', error instanceof Error ? error.name : 'unknown');
    }
  }

  function reportAdmitted(clerkUserId: string, newly: { at: Date; inviteRequired: boolean }, source: FreeRequestSource): void {
    deps.telemetry?.admitted({ clerkUserId, admittedAt: newly.at, source, inviteRequired: newly.inviteRequired });
    schedulePlanSync(clerkUserId);
  }

  async function admitOrRefuse(clerkUserId: string): Promise<Admission> {
    try {
      return await admit(clerkUserId);
    } catch (error: unknown) {
      // The transaction rolled back, so the invite and the stored entitlement are untouched.
      if (error instanceof FreeEntitlementReplacementRefused) return { kind: 'plan_unavailable', reason: 'paid_plan_active' };
      throw error;
    }
  }

  return {
    /**
     * Read-only state of the Free card for this owner (spec 2792 LC-5,
     * `GET /billing/offers`), from admission's own checks in admission's order:
     * `unavailable` where it would refuse the owner for a paid plan, another
     * computer or a pending checkout; `closed` while admission is off or an
     * invite is needed (new owners only); `full` where the WS-16 capacity port
     * or the global ceiling would answer busy, which includes a returning free
     * owner who no longer holds a place; otherwise `open`. An owner whose free
     * computer is live always sees `open`. Advisory: admission re-checks
     * everything under its locks. Writes nothing and takes no locks.
     */
    async offerState(clerkUserId: string): Promise<'open' | 'full' | 'closed' | 'unavailable'> {
      const current = await getActiveUserMachineByClerkId(db, clerkUserId, FREE_RUNTIME_SLOT);
      if (current && current.substrate !== 'metal') return 'unavailable';
      const entitlement = await db.executor.selectFrom('billing_entitlements').select('source')
        .where('clerk_user_id', '=', clerkUserId).executeTakeFirst();
      const free = entitlement?.source === 'free';
      const at = now();
      const atIso = at.toISOString();
      if (entitlement && !free && !await storedEntitlementEnded(db, clerkUserId, atIso)) return 'unavailable';
      // Admission answers `existing` here for a free owner, before any capacity check.
      if (current && current.status !== 'failed') return free ? 'open' : 'unavailable';
      if (await hasOtherLiveRuntime(db, clerkUserId)) return 'unavailable';
      if (!await paidRightsEnded(db, clerkUserId, atIso)) return 'unavailable';
      if (await paidCheckoutPending(db, clerkUserId, at)) return 'unavailable';
      if (!free) {
        const [admissionOpen, inviteRequired] = await Promise.all([
          switches.admissionOpen(clerkUserId), switches.inviteRequired(clerkUserId),
        ]);
        if (!admissionOpen) return 'closed';
        const invite = await readAdmissionInvite(db, clerkUserId, at, deps.capacity);
        if (invite === 'invalid' || (inviteRequired && invite === 'none')) return 'closed';
      }
      // The build claim's decision (claimFreeSlot), read without its lock.
      if (free && await countsAsFreeOwner(db, clerkUserId, at, config.maxProvisionAttempts)) return 'open';
      if (free && await readAdmissionInvite(db, clerkUserId, at, deps.capacity) === 'invalid') return 'closed';
      if (deps.capacity && await deps.capacity.peek(db, { clerkUserId, at }) === 'busy') return 'full';
      return await countFreeOwners(db, at, config.maxProvisionAttempts) >= config.maxRuntimes ? 'full' : 'open';
    },
    /**
     * Read-only: whether provisioning would admit or continue this owner on the
     * free plan (ignoring the global ceiling, which `provision` answers as
     * busy). The onboarding journey uses it to offer the free plan instead of
     * checkout. Writes nothing and takes no locks.
     */
    async isEligible(clerkUserId: string, runtimeSlot: string = FREE_RUNTIME_SLOT): Promise<boolean> {
      if (runtimeSlot !== FREE_RUNTIME_SLOT) return false;
      const current = await getActiveUserMachineByClerkId(db, clerkUserId, FREE_RUNTIME_SLOT);
      if (current && current.substrate !== 'metal') return false;
      const entitlement = await db.executor.selectFrom('billing_entitlements').select('source')
        .where('clerk_user_id', '=', clerkUserId).executeTakeFirst();
      const free = entitlement?.source === 'free';
      const at = now();
      const atIso = at.toISOString();
      // The same order as admission, so the journey, billing status, and provisioning agree.
      if (entitlement && !free && !await storedEntitlementEnded(db, clerkUserId, atIso)) return false;
      // A metal runtime without a free entitlement belongs to another plan.
      if (!free && current && current.status !== 'failed') return false;
      if (await hasOtherLiveRuntime(db, clerkUserId)) return false;
      if (!await paidRightsEnded(db, clerkUserId, atIso)) return false;
      if (await paidCheckoutPending(db, clerkUserId, at)) return false;
      if (free) return true;
      // The Free offer is shown only while new admissions are open.
      if (!await switches.admissionOpen(clerkUserId)) return false;
      const invite = await readAdmissionInvite(db, clerkUserId, at, deps.capacity);
      return invite !== 'invalid' && (invite !== 'none' || !await switches.inviteRequired(clerkUserId));
    },

    /**
     * Fails the owner's free runtime if its first boot never registered within
     * the registration window (journey read path); see failExpiredProvisioning.
     */
    async reconcileStaleRuntime(clerkUserId: string, runtimeSlot: string = FREE_RUNTIME_SLOT): Promise<void> {
      if (runtimeSlot !== FREE_RUNTIME_SLOT || !deps.metal.failExpiredProvisioning) return;
      await deps.metal.failExpiredProvisioning(clerkUserId, runtimeSlot);
    },

    async provision(input: { clerkUserId: string; handle: string; source?: FreeRequestSource }): Promise<FreeProvisionOutcome> {
      const source = input.source ?? 'explicit';
      // Outside the admission transaction: a build whose registration window
      // closed is failed first, so a repeat request retries it instead of
      // returning a runtime that can never register (no maintenance worker needed).
      await reconcileExpired(input.clerkUserId);
      const admission = await admitOrRefuse(input.clerkUserId);
      // The admission transaction has committed (or rolled back) here: report outside it.
      if (admission.kind === 'admitted' && admission.newly) reportAdmitted(input.clerkUserId, admission.newly, source);
      if (admission.kind === 'admitted' || admission.kind === 'existing') await runAfterAdmitted(input.clerkUserId);
      if (admission.kind === 'existing') return admission;
      // An owner under account deletion is not refused the plan; nothing about them is recorded.
      if (admission.kind === 'deletion_pending') return { kind: admission.kind };
      if (admission.kind !== 'admitted') {
        await reportRefusal(input.clerkUserId, admission.kind, admission.reason, source);
        return { kind: admission.kind };
      }
      // Set when the free ceiling (not a full host) refused the claim, so the
      // refusal is reported after the claim transaction ends.
      let ceilingRefused = false;
      const result = await deps.metal.provision({
        clerkUserId: input.clerkUserId, handle: input.handle, tier: 'free', runtimeSlot: FREE_RUNTIME_SLOT,
      }, {
        admit: async (trx) => {
          const refused = await claimFreeSlot(trx, input.clerkUserId);
          ceilingRefused = refused === 'busy';
          return refused;
        },
      });
      if ('error' in result) {
        if (result.error === 'busy' && ceilingRefused) await reportRefusal(input.clerkUserId, 'busy', undefined, source);
        switch (result.error) {
          case 'busy':
          case 'throttled':
          case 'retry_exhausted':
          case 'support_required':
            return { kind: result.error };
          default:
            return { kind: 'provisioning_unavailable' };
        }
      }
      const machine = await getActiveUserMachineByClerkId(db, input.clerkUserId, FREE_RUNTIME_SLOT);
      if (!machine || machine.machineId !== result.machineId) return { kind: 'provisioning_unavailable' };
      // The runtime row has committed: sync again so Clerk also gets the substrate.
      schedulePlanSync(input.clerkUserId);
      return { kind: 'created', runtime: toRecord(machine) };
    },
  };
}

export type FreeRuntimeProvisioner = ReturnType<typeof createFreeRuntimeProvisioner>;

export interface FreeTierRuntime {
  config: FreeTierConfig;
  capacity?: FreeCapacityPort;
  provisioner?: FreeRuntimeProvisioner;
}

/** Startup composition: free signup needs the metal provisioner, else it stays unavailable (503). */
export function createFreeTierRuntime(input: {
  db: PlatformDB;
  config: FreeTierConfig | undefined;
  metal: (Pick<MetalProvisioner, 'provision'> & Partial<Pick<MetalProvisioner, 'failExpiredProvisioning'>>) | undefined;
  /** Server-side PostHog flags (ENG-608); unconfigured or absent keeps the env behavior. */
  flags?: ServerFeatureFlags;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  log?: (message: string) => void;
  afterAdmitted?: FreeRuntimeProvisionerDeps['afterAdmitted'];
  telemetry?: FreeTierTelemetry;
  planSync?: FreeRuntimeProvisionerDeps['planSync'];
  capacity?: FreeCapacityPort;
}): FreeTierRuntime | undefined {
  if (!input.config) return undefined;
  const capacity = input.capacity ?? configuredGrowthCapacity(input.env ?? process.env, input.flags, input.config);
  const runtime = { config: input.config, ...(capacity ? { capacity } : {}) };
  if (!input.metal) {
    (input.log ?? ((message: string) => console.warn(message)))(
      '[platform] free tier enabled without a configured metal substrate; free signup is unavailable');
    return runtime;
  }
  return {
    ...runtime,
    provisioner: createFreeRuntimeProvisioner({
      db: input.db, config: input.config, metal: input.metal,
      switches: createFreeTierSwitches(input.flags, input.config), ...(input.env ? { env: input.env } : {}),
      ...(input.now ? { now: input.now } : {}),
      ...(input.afterAdmitted ? { afterAdmitted: input.afterAdmitted } : {}),
      ...(input.telemetry ? { telemetry: input.telemetry } : {}),
      ...(input.planSync ? { planSync: input.planSync } : {}),
      ...(capacity ? { capacity } : {}),
    }),
  };
}
