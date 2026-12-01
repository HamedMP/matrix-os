import { MATRIX_FREE_PLAN_SLUG } from '@matrix-os/contracts';
import { MATRIX_TELEMETRY_EVENTS } from '@matrix-os/observability';
import type { PlatformDB } from '../db.js';
import type { OwnerTelemetryCapture } from '../owner-plan-identity.js';
import type { MetalBuildLifecycle } from '../substrates/metal-provisioner.js';
import { isFreeMetalRuntime } from './free-runtime.js';
import { FREE_DAILY_ALLOWANCE_MICROUSD, FREE_MONTHLY_ALLOWANCE_CAP_MICROUSD, readMonthAllowanceUsage } from './funded-policy.js';

/**
 * Server-side PostHog events for the free plan lifecycle (spec 2691, ENG-520).
 * The distinct id is always the owner's Clerk user id. Properties are product
 * facts only (reason codes, durations, internal machine ids): no email,
 * handle, IP address, host or provider detail. Every method is
 * fire-and-forget and swallows capture failures, so telemetry never blocks or
 * fails admission, provisioning, sleep, wake or funded AI.
 *
 * Events about a free runtime also set the owner's person properties
 * (`matrix_plan`, `matrix_substrate`); admission sets `free_admitted_at` once.
 */

export type FreeAdmissionRefusalReason =
  | 'invite_required'
  | 'capacity_full'
  | 'admission_closed'
  | 'paid_plan_active'
  | 'runtime_exists'
  | 'checkout_pending';

/** Which request path asked for the free plan: an explicit free request, the implicit no-plan path, or the onboarding journey. */
export type FreeRequestSource = 'explicit' | 'implicit' | 'journey';

/** What woke a sleeping free runtime: an owner HTTP request, an owner WebSocket, or the scheduled-wake pass. */
export type FreeWakeTrigger = 'request' | 'websocket' | 'scheduled' | 'sleep_cancelled';

export type FreeSleepReason = 'idle' | 'idle_guard' | 'host_asleep';

export type FreeAllowanceWindow = 'daily' | 'monthly';

export interface FreeTierTelemetry {
  admitted(input: { clerkUserId: string; admittedAt: Date; source: FreeRequestSource; inviteRequired: boolean }): void;
  refused(input: { clerkUserId: string; reason: FreeAdmissionRefusalReason; source: FreeRequestSource }): void;
  buildStarted(input: { clerkUserId: string; machineId: string; attempt: number }): void;
  ready(input: { clerkUserId: string; machineId: string; buildDurationMs: number }): void;
  failed(input: { clerkUserId: string; machineId?: string; failureCode: string }): void;
  slept(input: { clerkUserId: string; machineId: string; reason: FreeSleepReason }): void;
  woke(input: { clerkUserId: string; machineId: string; trigger: FreeWakeTrigger; wakeDurationMs: number }): void;
  allowanceExhausted(input: { clerkUserId: string; window: FreeAllowanceWindow }): void;
}

const FREE_PERSON = { matrix_plan: MATRIX_FREE_PLAN_SLUG, matrix_substrate: 'metal' } as const;

function durationMs(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
}

export function createFreeTierTelemetry(
  capture: OwnerTelemetryCapture | undefined,
  log: (message: string) => void = (message) => console.warn(message),
): FreeTierTelemetry {
  function emit(input: Parameters<OwnerTelemetryCapture>[0]): void {
    if (!capture) return;
    try {
      capture(input);
    } catch (error: unknown) {
      log(`[free-tier] telemetry capture failed for ${input.event}: ${error instanceof Error ? error.name : typeof error}`);
    }
  }
  const E = MATRIX_TELEMETRY_EVENTS;
  return {
    admitted({ clerkUserId, admittedAt, source, inviteRequired }) {
      emit({
        event: E.FREE_PLAN_ADMITTED, distinctId: clerkUserId,
        properties: { request_source: source, invite_required: inviteRequired },
        set: { ...FREE_PERSON, matrix_plan_status: 'active' },
        setOnce: { free_admitted_at: admittedAt.toISOString() },
      });
    },
    refused({ clerkUserId, reason, source }) {
      emit({ event: E.FREE_ADMISSION_REFUSED, distinctId: clerkUserId, properties: { reason, request_source: source } });
    },
    buildStarted({ clerkUserId, machineId, attempt }) {
      emit({ event: E.FREE_RUNTIME_BUILD_STARTED, distinctId: clerkUserId, properties: { machine_id: machineId, attempt }, set: FREE_PERSON });
    },
    ready({ clerkUserId, machineId, buildDurationMs }) {
      emit({
        event: E.FREE_RUNTIME_READY, distinctId: clerkUserId,
        properties: { machine_id: machineId, build_duration_ms: durationMs(buildDurationMs) }, set: FREE_PERSON,
      });
    },
    failed({ clerkUserId, machineId, failureCode }) {
      emit({
        event: E.FREE_RUNTIME_FAILED, distinctId: clerkUserId,
        properties: { failure_code: failureCode, ...(machineId ? { machine_id: machineId } : {}) }, set: FREE_PERSON,
      });
    },
    slept({ clerkUserId, machineId, reason }) {
      emit({ event: E.FREE_RUNTIME_SLEPT, distinctId: clerkUserId, properties: { machine_id: machineId, reason }, set: FREE_PERSON });
    },
    woke({ clerkUserId, machineId, trigger, wakeDurationMs }) {
      emit({
        event: E.FREE_RUNTIME_WOKE, distinctId: clerkUserId,
        properties: { machine_id: machineId, trigger, wake_duration_ms: durationMs(wakeDurationMs) }, set: FREE_PERSON,
      });
    },
    allowanceExhausted({ clerkUserId, window }) {
      emit({ event: E.FREE_AI_ALLOWANCE_EXHAUSTED, distinctId: clerkUserId, properties: { window }, set: FREE_PERSON });
    },
  };
}

/** Free runtime checks waiting on Postgres at once; above it an event is dropped (and logged). */
export const FREE_LIFECYCLE_PENDING_MAX = 256;

export interface FreeRuntimeLifecycleReporter {
  /** Metal build hooks: a free-tier build start is reported directly; a failure after checking the row is free. */
  metal: MetalBuildLifecycle;
  /** A guest registered: reports `free_runtime_ready` for a free metal runtime with its build time. */
  registered(machine: { machineId: string; clerkUserId: string; substrate: string; provisionedAt: string | null }, at: Date): void;
  /** A wake moved a runtime to running: reports `free_runtime_woke` for a free metal runtime. */
  woke(input: { machineId: string; clerkUserId: string; trigger: FreeWakeTrigger; wakeDurationMs: number }): void;
  /** Resolves once every pending check has settled (shutdown). */
  drain(): Promise<void>;
}

/**
 * Routes runtime lifecycle facts to free plan events. Sources that also see
 * paid runtimes (metal build failures, registration, wakes) are checked
 * against Postgres (`isFreeMetalRuntime`) off the caller's path; a check that
 * fails is logged and the event dropped, never retried into the caller.
 */
export function createFreeRuntimeLifecycleReporter(deps: {
  db: PlatformDB;
  telemetry: FreeTierTelemetry;
  log?: (message: string) => void;
  maxPending?: number;
}): FreeRuntimeLifecycleReporter {
  const log = deps.log ?? ((message: string) => console.warn(message));
  const maxPending = deps.maxPending ?? FREE_LIFECYCLE_PENDING_MAX;
  const pending = new Set<Promise<void>>();

  function whenFree(event: string, machineId: string, report: () => void): void {
    if (pending.size >= maxPending) {
      log(`[free-tier] dropped ${event} telemetry: ${pending.size} checks pending`);
      return;
    }
    const check = (async () => {
      try {
        if (await isFreeMetalRuntime(deps.db.executor, machineId)) report();
      } catch (error: unknown) {
        log(`[free-tier] ${event} telemetry check failed: ${error instanceof Error ? error.name : typeof error}`);
      }
    })();
    pending.add(check);
    void check.finally(() => { pending.delete(check); });
  }

  return {
    metal: {
      buildStarted(input) {
        if (input.tier !== 'free') return;
        deps.telemetry.buildStarted({ clerkUserId: input.clerkUserId, machineId: input.machineId, attempt: input.attempt });
      },
      buildFailed(input) {
        whenFree('free_runtime_failed', input.machineId, () => deps.telemetry.failed(input));
      },
    },
    registered(machine, at) {
      if (machine.substrate !== 'metal') return;
      const started = machine.provisionedAt === null ? Number.NaN : Date.parse(machine.provisionedAt);
      whenFree('free_runtime_ready', machine.machineId, () => deps.telemetry.ready({
        clerkUserId: machine.clerkUserId, machineId: machine.machineId, buildDurationMs: at.getTime() - started,
      }));
    },
    woke(input) {
      whenFree('free_runtime_woke', input.machineId, () => deps.telemetry.woke(input));
    },
    async drain() {
      await Promise.allSettled([...pending]);
    },
  };
}

/** Owner, window and period keys remembered to report an exhaustion once; oldest evicted first. */
export const FREE_ALLOWANCE_REPORTED_MAX = 10_000;

/**
 * Turns funded AI refusals of a free runtime into one
 * `free_ai_allowance_exhausted` per owner, window and period (per replica).
 * `budget_exceeded` is the monthly cap. `insufficient_credit` is the monthly
 * cap when the cap left today less than the full daily allowance, else the
 * daily allowance. The window is read from the ledger off the request path.
 */
export function createFreeAllowanceExhaustionReporter(deps: {
  db: PlatformDB;
  telemetry: FreeTierTelemetry;
  log?: (message: string) => void;
  maxPending?: number;
}): {
  refused(input: { ownerId: string; code: 'insufficient_credit' | 'budget_exceeded'; at: Date }): void;
  drain(): Promise<void>;
} {
  const log = deps.log ?? ((message: string) => console.warn(message));
  const maxPending = deps.maxPending ?? FREE_LIFECYCLE_PENDING_MAX;
  const pending = new Set<Promise<void>>();
  // Insertion-ordered; capped at FREE_ALLOWANCE_REPORTED_MAX.
  const reported = new Set<string>();

  async function windowFor(ownerId: string, code: 'insufficient_credit' | 'budget_exceeded', at: Date): Promise<FreeAllowanceWindow> {
    if (code === 'budget_exceeded') return 'monthly';
    const earlier = await readMonthAllowanceUsage(deps.db.executor, ownerId, at);
    return FREE_MONTHLY_ALLOWANCE_CAP_MICROUSD - earlier < FREE_DAILY_ALLOWANCE_MICROUSD ? 'monthly' : 'daily';
  }

  return {
    refused({ ownerId, code, at }) {
      if (pending.size >= maxPending) {
        log(`[free-tier] dropped free_ai_allowance_exhausted telemetry: ${pending.size} checks pending`);
        return;
      }
      const check = (async () => {
        try {
          const window = await windowFor(ownerId, code, at);
          const period = window === 'daily' ? at.toISOString().slice(0, 10) : at.toISOString().slice(0, 7);
          const key = `${ownerId}:${window}:${period}`;
          if (reported.has(key)) return;
          reported.add(key);
          if (reported.size > FREE_ALLOWANCE_REPORTED_MAX) {
            const oldest = reported.values().next().value;
            if (oldest !== undefined) reported.delete(oldest);
          }
          deps.telemetry.allowanceExhausted({ clerkUserId: ownerId, window });
        } catch (error: unknown) {
          log(`[free-tier] free_ai_allowance_exhausted check failed: ${error instanceof Error ? error.name : typeof error}`);
        }
      })();
      pending.add(check);
      void check.finally(() => { pending.delete(check); });
    },
    async drain() {
      await Promise.allSettled([...pending]);
    },
  };
}
