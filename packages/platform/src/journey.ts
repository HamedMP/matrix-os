import { appStoreBuildState, type AppStoreBuildState } from './app-store/builds.js';
import { neverRegistered } from './substrates/metal-registration-window.js';
import { takesOnDemandPath } from './substrates/substrate-wake.js';
import { randomUUID } from 'node:crypto';
import {
  appendJourneyTransition,
  getActiveUserMachineByClerkId,
  getSettlingCheckoutAttempt,
  getLatestJourneyEvent,
  getOnboardingFirstRun,
  insertOnboardingFirstRunIfAbsent,
  listRunningMachinesMissingFirstRun,
  type BillingCheckoutAttemptRecord,
  type OnboardingFirstRunRecord,
  type PlatformDB,
  type UserMachineRecord,
} from './db.js';
import { getRuntimeAccessDecision, type BillingEntitlement, type RuntimeAccessDecision } from './billing.js';
import { resolveEffectiveBillingEntitlementForSlot } from './billing-entitlement-resolver.js';
import { provisioningClassNeedsNoPlan } from './database/user-machine-records.js';
import { errorNameOf, logEvent } from './structured-log.js';
import {
  getActivePrebillingIntent,
  type PrebillingProvisioningIntent,
} from './prebilling-provisioning-store.js';

export const DEFAULT_SETTLING_WINDOW_MS = 10 * 60 * 1000;

export type JourneyPhase =
  | 'account_required'
  | 'plan_required'
  | 'payment_settling'
  | 'install_choices_required'
  | 'provisioning'
  | 'provisioning_failed'
  | 'first_run'
  | 'ready';

export type JourneyActionKind =
  | 'open_plans'
  | 'wait'
  | 'choose_default_installs'
  | 'choose_region'
  | 'start_provision'
  | 'retry_provision'
  | 'contact_support'
  | 'begin_first_run'
  | 'open_shell'
  | 'none';

export type ProvisioningStage = 'creating_server' | 'booting' | 'registering' | 'finalizing';

export interface JourneyReadinessAnnotation {
  status: 'ok' | 'degraded';
  failing: string[];
}

export interface JourneyState {
  phase: JourneyPhase;
  detail: string;
  nextAction: { kind: JourneyActionKind; url?: string };
  progress?: { stage: ProvisioningStage; startedAt: string };
  failure?: { retryable: boolean; attempt: number };
  settling?: { since: string; delayed: boolean };
  readiness?: JourneyReadinessAnnotation;
  /** The pre-VPS Guardian help card; only `GET /api/journey` sets it. */
  guardianMessage?: { id: string; text: string; createdAt: string; dismissible: true };
}

export interface JourneyDerivationInputs {
  entitlement: BillingEntitlement | null;
  /** Newest checkout attempt for the user, if any. */
  checkoutAttempt: BillingCheckoutAttemptRecord | null;
  /** The single non-deleted machine for the user/slot, any status, if any. */
  liveMachine: UserMachineRecord | null;
  /** The immutable checkout-bound provisioning intent, while it is unfinished. */
  prebillingIntent: PrebillingProvisioningIntent | null;
  firstRun: OnboardingFirstRunRecord | null;
  now: Date;
  settlingWindowMs: number;
  maxProvisionAttempts: number;
  appOrigin: string;
  /** Optional readiness annotation supplied by a caller (Phase C); omitted in Phase B. */
  readiness?: JourneyReadinessAnnotation;
  /**
   * The owner can take the free plan (spec 2691): invited or already admitted,
   * with no paid entitlement and no non-metal runtime in the slot. They skip
   * plans and checkout and build their free metal runtime instead.
   */
  freePlanEligible?: boolean;
  /** The slot the caller asked about; absent for the account's own answer. */
  requestedRuntimeSlot?: string;
  /**
   * An App Store owner with no computer (spec 2796): `region_needed` asks
   * where to build first; `lapsed` means Apple's subscription no longer pays,
   * whatever the entitlement still says.
   */
  appStoreBuild?: AppStoreBuildState;
}

/**
 * Access to the machine the caller asked about, decided as the authenticated
 * runtime route decides it: a machine whose class needs no plan (a connected
 * server, a preview) is let in without one. Without a named slot the answer
 * stays the account's, so it never rests on such a machine.
 */
export function journeyRuntimeAccess(
  entitlement: BillingEntitlement | null,
  liveMachine: UserMachineRecord | null,
  requestedRuntimeSlot: string | undefined,
  now: Date,
): RuntimeAccessDecision {
  if (requestedRuntimeSlot && liveMachine?.runtimeSlot === requestedRuntimeSlot
    && provisioningClassNeedsNoPlan(liveMachine.provisioningClass)) {
    return { runtimeProxyAllowed: true, reason: 'active' };
  }
  // A free entitlement allows only a metal runtime, so the decision names the slot's runtime.
  return getRuntimeAccessDecision(entitlement, now, liveMachine?.substrate);
}

function plansUrl(appOrigin: string): string {
  const url = new URL(appOrigin);
  url.searchParams.set('plans', '1');
  return url.toString();
}

function planRequired(appOrigin: string): JourneyState {
  return {
    phase: 'plan_required',
    detail: 'Choose a plan to create your Matrix computer.',
    nextAction: { kind: 'open_plans', url: plansUrl(appOrigin) },
  };
}

function shellUrl(appOrigin: string): string {
  return new URL('/', appOrigin).toString();
}

// An entitlement is "pre-activation" when the user has never reached an
// access-granting state: no row at all, or a Stripe status that precedes
// activation. A lapsed entitlement (was active, now canceled/ended/unpaid/past
// grace) is NOT pre-activation and must route to plan_required so a churned
// subscriber is never trapped in payment_settling.
function isPreActivationEntitlement(entitlement: BillingEntitlement | null): boolean {
  if (!entitlement) return true;
  return entitlement.status === 'incomplete' || entitlement.status === 'none';
}

function deriveProvisioningStage(machine: UserMachineRecord): ProvisioningStage {
  if (
    machine.status === 'recovering'
    || machine.status === 'suspending'
    || machine.status === 'suspended'
    || machine.status === 'resuming'
  ) return 'finalizing';
  if (!machine.hetznerServerId) return 'creating_server';
  if (!machine.publicIPv4) return 'booting';
  return 'registering';
}

/**
 * Pure journey-phase derivation (spec 092 R1/R3). Assumes the caller has already
 * authenticated the user; `account_required` is therefore never emitted here.
 * No I/O — all inputs are pre-fetched so this is exhaustively unit-testable.
 */
export function deriveJourneyPhase(inputs: JourneyDerivationInputs): JourneyState {
  const {
    entitlement,
    checkoutAttempt,
    liveMachine,
    prebillingIntent,
    firstRun,
    now,
    settlingWindowMs,
    maxProvisionAttempts,
    appOrigin,
  } = inputs;
  const access = journeyRuntimeAccess(entitlement, liveMachine, inputs.requestedRuntimeSlot, now);

  // Free eligibility already excludes a current paid checkout that is still settling.
  const freePlan = Boolean(inputs.freePlanEligible)
    && (!liveMachine || liveMachine.substrate === 'metal');

  if (!access.runtimeProxyAllowed && !freePlan) {
    // Billing branch. Settling only applies pre-activation; a lapsed entitlement
    // falls straight through to plan_required.
    if (isPreActivationEntitlement(entitlement) && checkoutAttempt) {
      const ageMs = now.getTime() - new Date(checkoutAttempt.createdAt).getTime();
      const withinWindow = ageMs <= settlingWindowMs;
      const sustainsSettling =
        checkoutAttempt.status === 'paid' || (checkoutAttempt.status === 'open' && withinWindow);
      if (sustainsSettling) {
        const delayed = ageMs > settlingWindowMs; // only reachable for a `paid` attempt
        return {
          phase: 'payment_settling',
          detail: delayed
            ? 'Your payment is taking longer than expected to confirm.'
            : 'Activating your subscription…',
          nextAction: delayed ? { kind: 'contact_support' } : { kind: 'wait' },
          settling: { since: checkoutAttempt.createdAt, delayed },
        };
      }
    }
    return planRequired(appOrigin);
  }

  // Entitled branch.
  if (!liveMachine && freePlan && !access.runtimeProxyAllowed) {
    // Free VMs take no install choices, so clients that cannot show them
    // (Native Mobile) start the build directly; the web shows its usual step.
    return {
      phase: 'install_choices_required',
      detail: 'Set up your free Matrix computer.',
      nextAction: { kind: 'start_provision' },
    };
  }
  if (!liveMachine) {
    if (prebillingIntent) {
      if (prebillingIntent.state === 'preparation_failed') {
        return {
          phase: 'provisioning_failed',
          detail: 'Setting up your computer ran into a problem.',
          nextAction: { kind: 'retry_provision' },
          failure: { retryable: true, attempt: 1 },
        };
      }
      return {
        phase: 'provisioning',
        detail: 'Finishing your Matrix computer…',
        nextAction: { kind: 'wait' },
        progress: { stage: 'creating_server', startedAt: prebillingIntent.createdAt },
      };
    }
    if (entitlement?.source === 'app_store') {
      // App Store plans take no install choices; the computer goes to the region chosen when buying.
      if (inputs.appStoreBuild === 'lapsed') return planRequired(appOrigin);
      return inputs.appStoreBuild === 'region_needed'
        ? { phase: 'install_choices_required', detail: 'Choose where your Matrix computer runs.', nextAction: { kind: 'choose_region' } }
        : { phase: 'install_choices_required', detail: 'Set up your Matrix computer.', nextAction: { kind: 'start_provision' } };
    }
    return {
      phase: 'install_choices_required',
      detail: 'Choose default installs before building your Matrix computer.',
      nextAction: { kind: 'choose_default_installs' },
    };
  }

  // The authenticated runtime route wakes a provisioned metal VM. Let clients
  // reach that route instead of polling a journey response that cannot wake it.
  if (liveMachine.status === 'running'
    || (liveMachine.substrate === 'metal' && liveMachine.metalVmId && takesOnDemandPath(liveMachine))) {
    if (!firstRun) {
      return {
        phase: 'first_run',
        detail: 'Finish setting up your Matrix computer.',
        nextAction: { kind: 'begin_first_run' },
      };
    }
    return {
      phase: 'ready',
      detail: 'Your Matrix computer is ready.',
      nextAction: { kind: 'open_shell', url: shellUrl(appOrigin) },
      ...(inputs.readiness ? { readiness: inputs.readiness } : {}),
    };
  }

  switch (liveMachine.status) {
    case 'enrolling':
      // A connected server that has not checked in yet: there is nothing to build.
      return {
        phase: 'provisioning',
        detail: 'Connecting your computer…',
        nextAction: { kind: 'wait' },
        progress: { stage: 'registering', startedAt: liveMachine.provisionedAt },
      };
    case 'provisioning':
    case 'recovering':
      return {
        phase: 'provisioning',
        detail: 'Building your Matrix computer…',
        nextAction: { kind: 'wait' },
        progress: { stage: deriveProvisioningStage(liveMachine), startedAt: liveMachine.provisionedAt },
      };
    case 'suspending':
    case 'suspended':
    case 'resuming':
      return {
        phase: 'provisioning',
        detail: 'Restarting your Matrix computer…',
        nextAction: { kind: 'wait' },
        progress: { stage: deriveProvisioningStage(liveMachine), startedAt: liveMachine.provisionedAt },
      };
    case 'failed': {
      // A computer that once ran is not retried from onboarding: the retry
      // would retire its server. Only a first build that never registered is.
      // A failed free metal row's attempt count binds only the next free build;
      // an owner now on a paid plan rebuilds on the paid path with its own count.
      const paidRebuild = liveMachine.substrate === 'metal' && entitlement?.source !== 'free' && access.runtimeProxyAllowed;
      const retryable = (paidRebuild || liveMachine.attempt < maxProvisionAttempts) && neverRegistered(liveMachine);
      return {
        phase: 'provisioning_failed',
        detail: retryable
          ? 'Setting up your computer ran into a problem.'
          : 'We could not set up your computer after several attempts.',
        nextAction: retryable ? { kind: 'retry_provision' } : { kind: 'contact_support' },
        failure: { retryable, attempt: liveMachine.attempt },
      };
    }
    default:
      // Unknown/terminal status (e.g. deleted shouldn't appear here): treat as start.
      return {
        phase: 'provisioning',
        detail: 'Ready to build your Matrix computer.',
        nextAction: { kind: 'start_provision' },
      };
  }
}

export interface LoadJourneyDeps {
  db: PlatformDB;
  now?: () => Date;
  settlingWindowMs?: number;
  maxProvisionAttempts: number;
  appOrigin: string;
  env?: NodeJS.ProcessEnv;
  runtimeSlot?: string;
  readiness?: JourneyReadinessAnnotation;
  /** Records a telemetry event when the phase changes. Defaults to true. */
  recordTransition?: boolean;
  /** Free-plan eligibility (spec 2691); absent when the free tier is not configured. */
  resolveFreePlanEligibility?: (clerkUserId: string, runtimeSlot: string) => Promise<boolean>;
}

/**
 * Fetches the inputs for a user and derives their journey state. Records a
 * journey-transition telemetry event (best-effort, write-behind) when the
 * computed phase differs from the last recorded one. Performs no provider calls.
 */
export async function loadJourney(clerkUserId: string, deps: LoadJourneyDeps): Promise<JourneyState> {
  const now = (deps.now ?? (() => new Date()))();
  const [entitlement, checkoutAttempt, liveMachine, prebillingIntent, firstRun] = await Promise.all([
    resolveEffectiveBillingEntitlementForSlot(deps.db, clerkUserId, now, deps.runtimeSlot, deps.env),
    getSettlingCheckoutAttempt(deps.db, clerkUserId, deps.runtimeSlot),
    getActiveUserMachineByClerkId(deps.db, clerkUserId, deps.runtimeSlot),
    getActivePrebillingIntent(deps.db, clerkUserId, deps.runtimeSlot),
    getOnboardingFirstRun(deps.db, clerkUserId),
  ]);

  // Only owners without access are asked; a paid journey never consults the free tier.
  const freePlanEligible = deps.resolveFreePlanEligibility
    && !journeyRuntimeAccess(entitlement, liveMachine ?? null, deps.runtimeSlot, now).runtimeProxyAllowed
    ? await deps.resolveFreePlanEligibility(clerkUserId, deps.runtimeSlot ?? 'primary')
    : false;
  const appStoreBuild = entitlement?.source === 'app_store' && !liveMachine
    ? await appStoreBuildState(deps.db, entitlement, now)
    : undefined;

  const state = deriveJourneyPhase({
    entitlement,
    checkoutAttempt: checkoutAttempt ?? null,
    liveMachine: liveMachine ?? null,
    prebillingIntent: prebillingIntent ?? null,
    firstRun: firstRun ?? null,
    now,
    settlingWindowMs: deps.settlingWindowMs ?? DEFAULT_SETTLING_WINDOW_MS,
    maxProvisionAttempts: deps.maxProvisionAttempts,
    appOrigin: deps.appOrigin,
    readiness: deps.readiness,
    freePlanEligible,
    requestedRuntimeSlot: deps.runtimeSlot,
    ...(appStoreBuild ? { appStoreBuild } : {}),
  });

  if (deps.recordTransition !== false) {
    await recordJourneyTransition(deps.db, clerkUserId, state, now).catch((err: unknown) => {
      // Telemetry is non-authoritative: never fail the read on a write error.
      logEvent('WARNING', 'journey.transition_record_failed', { clerkUserId, errorName: errorNameOf(err) });
    });
  }

  return state;
}

export interface FirstRunProbeResult {
  completedAt: string;
  goal?: string | null;
}

/**
 * Backfills server-owned first-run records for legacy users — those whose
 * machine predates the write-behind path. Runs OFF the journey read path (the
 * reconciler calls it): the read path never probes a VPS, so it stays fast and
 * never hangs. `probe` returns a result for a completed onboarding, null for
 * not-completed-or-unreachable; unreachable machines simply retry next pass.
 * Persists with DO NOTHING so it can never clobber an authoritative write-behind.
 */
export async function backfillFirstRunRecords(
  db: PlatformDB,
  opts: { probe: (machine: UserMachineRecord) => Promise<FirstRunProbeResult | null>; limit?: number },
): Promise<{ checked: number; filled: number }> {
  const machines = await listRunningMachinesMissingFirstRun(db, opts.limit ?? 25);
  let filled = 0;
  for (const machine of machines) {
    let result: FirstRunProbeResult | null;
    try {
      result = await opts.probe(machine);
    } catch (err: unknown) {
      // Unreachable / transient probe failure — log so systematic failures are
      // visible, then skip and retry on a later reconciler pass.
      // INFO: the next pass retries, so a brief outage must not open a Guardian case.
      logEvent('INFO', 'journey.first_run_backfill_probe_failed', {
        clerkUserId: machine.clerkUserId,
        handle: machine.handle,
        machineId: machine.machineId,
        errorName: errorNameOf(err),
      });
      continue;
    }
    if (!result) continue;
    await insertOnboardingFirstRunIfAbsent(db, {
      clerkUserId: machine.clerkUserId,
      completedAt: result.completedAt,
      goal: result.goal ?? null,
      source: 'backfill',
    });
    filled += 1;
  }
  return { checked: machines.length, filled };
}

/** Appends a journey event only when the phase differs from the latest recorded one. */
export async function recordJourneyTransition(
  db: PlatformDB,
  clerkUserId: string,
  state: JourneyState,
  now: Date,
): Promise<void> {
  // Unlocked fast path for the common unchanged read; the locked recheck below is authoritative.
  const last = await getLatestJourneyEvent(db, clerkUserId);
  if (last && last.toPhase === state.phase) return;
  const detail = state.settling?.delayed ? 'confirmation_delayed' : state.failure ? `attempt_${state.failure.attempt}` : null;
  const accepted = await appendJourneyTransition(db, {
    id: randomUUID(),
    clerkUserId,
    toPhase: state.phase,
    detail,
    at: now.toISOString(),
  });
  if (!accepted) return;
  logEvent('INFO', 'journey.phase', {
    clerkUserId,
    from: accepted.fromPhase ?? undefined,
    to: state.phase,
    phase: state.phase,
    detail: detail ?? undefined,
  });
}
