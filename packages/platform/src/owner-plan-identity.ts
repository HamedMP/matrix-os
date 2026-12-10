import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod/v4';
import type { PlatformDB } from './db.js';

/**
 * Owner plan identity (spec 2691, ENG-520): makes every owner's plan visible
 * outside Postgres, as Clerk public metadata (`matrixPlan`, `matrixPlanStatus`,
 * `matrixSubstrate`, `freeAdmittedAt`) and as PostHog person properties
 * (`matrix_plan`, `matrix_plan_status`, `matrix_substrate`, `free_admitted_at`).
 *
 * Postgres stays the source of truth: a sync always reads the stored
 * entitlement and primary runtime at the time it runs, never a value carried
 * from the caller, so a late or repeated sync can only write the current
 * state. Syncs run after the owner's write has committed and never inside a
 * transaction. A failed write is logged and healed by the next sync for the
 * owner or by `reconcileOwnerPlanIdentities` (bounded, idempotent backfill).
 */

export const CLERK_METADATA_TIMEOUT_MS = 10_000;
export const CLERK_METADATA_ATTEMPTS = 3;
const CLERK_METADATA_BACKOFF_MS = 500;
/** Scheduled syncs in flight at once (per replica); above it a sync is dropped and the backfill heals it. */
export const OWNER_PLAN_SYNC_MAX_IN_FLIGHT = 256;
export const OWNER_PLAN_RECONCILE_MAX_LIMIT = 500;
/** Write-then-reread rounds per sync before giving up to the next sync or the backfill. */
export const OWNER_PLAN_SYNC_MAX_ROUNDS = 3;

const ClerkUserIdSchema = z.string().regex(/^user_[A-Za-z0-9]{1,128}$/);

export interface OwnerPlanFacts {
  clerkUserId: string;
  /** The stored entitlement's plan slug (`matrix_free` on the free plan). */
  matrixPlan: string;
  matrixPlanStatus: string;
  /** The primary runtime's substrate, when the owner has one. */
  matrixSubstrate?: string;
  /** When the owner was admitted to the free plan (the free entitlement's start). */
  freeAdmittedAt?: string;
}

type Log = (message: string, fields: Record<string, string | number>) => void;
const defaultLog: Log = (message, fields) => console.warn(`[owner-plan] ${message}`, JSON.stringify(fields));

function errorKind(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/** Reads the facts a sync writes, or null for an owner with no stored entitlement. */
export async function readOwnerPlanFacts(db: PlatformDB, clerkUserId: string): Promise<OwnerPlanFacts | null> {
  await db.ready;
  const entitlement = await db.executor.selectFrom('billing_entitlements')
    .select(['source', 'plan_slug', 'status', 'effective_from'])
    .where('clerk_user_id', '=', clerkUserId).executeTakeFirst();
  if (!entitlement) return null;
  const machine = await db.executor.selectFrom('user_machines').select('substrate')
    .where('clerk_user_id', '=', clerkUserId).where('runtime_slot', '=', 'primary')
    .where('deleted_at', 'is', null).executeTakeFirst();
  return {
    clerkUserId,
    matrixPlan: entitlement.plan_slug,
    matrixPlanStatus: entitlement.status,
    ...(machine ? { matrixSubstrate: machine.substrate } : {}),
    ...(entitlement.source === 'free' ? { freeAdmittedAt: new Date(entitlement.effective_from).toISOString() } : {}),
  };
}

export interface ClerkPlanMetadataWriter {
  /** Merges the facts into the user's Clerk public metadata. Never throws; false when every attempt failed. */
  write(facts: OwnerPlanFacts): Promise<boolean>;
}

function retryable(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export function createClerkPlanMetadataWriter(options: {
  secretKey: string;
  fetch?: typeof fetch;
  attempts?: number;
  sleep?: (ms: number) => Promise<unknown>;
  log?: Log;
}): ClerkPlanMetadataWriter {
  const request = options.fetch ?? fetch;
  const attempts = Math.max(1, options.attempts ?? CLERK_METADATA_ATTEMPTS);
  const sleep = options.sleep ?? ((ms: number) => delay(ms));
  const log = options.log ?? defaultLog;
  return {
    async write(facts) {
      if (!ClerkUserIdSchema.safeParse(facts.clerkUserId).success) {
        log('clerk_metadata_skipped', { reason: 'invalid_user_id' });
        return false;
      }
      // Clerk's metadata PATCH deep-merges, so unrelated public metadata is kept.
      // Keys this sync does not know (no runtime yet, never free) are left untouched.
      const body = JSON.stringify({
        public_metadata: {
          matrixPlan: facts.matrixPlan,
          matrixPlanStatus: facts.matrixPlanStatus,
          ...(facts.matrixSubstrate ? { matrixSubstrate: facts.matrixSubstrate } : {}),
          ...(facts.freeAdmittedAt ? { freeAdmittedAt: facts.freeAdmittedAt } : {}),
        },
      });
      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        try {
          const response = await request(`https://api.clerk.com/v1/users/${encodeURIComponent(facts.clerkUserId)}/metadata`, {
            method: 'PATCH',
            signal: AbortSignal.timeout(CLERK_METADATA_TIMEOUT_MS),
            redirect: 'error',
            headers: { Authorization: `Bearer ${options.secretKey}`, 'Content-Type': 'application/json' },
            body,
          });
          await response.body?.cancel();
          if (response.ok) return true;
          log('clerk_metadata_failed', { attempt, status: response.status });
          if (!retryable(response.status)) return false;
        } catch (error: unknown) {
          log('clerk_metadata_failed', { attempt, error: errorKind(error) });
        }
        if (attempt < attempts) await sleep(CLERK_METADATA_BACKOFF_MS * 2 ** (attempt - 1));
      }
      return false;
    },
  };
}

/**
 * A PostHog capture that may set person properties. Must not throw into
 * callers (wrapped anyway). It may return its delivery result; `false` counts
 * as a failed sync (the backfill uses this), `void` is fire-and-forget.
 */
export type OwnerTelemetryCapture = (input: {
  event: string;
  distinctId: string;
  properties?: Record<string, string | number | boolean>;
  set?: Record<string, string | number | boolean>;
  setOnce?: Record<string, string | number | boolean>;
}) => void | Promise<boolean>;

/** PostHog person properties for the facts (the same ones every free plan event sets). */
export function ownerPlanPersonProperties(facts: Pick<OwnerPlanFacts, 'matrixPlan' | 'matrixPlanStatus' | 'matrixSubstrate' | 'freeAdmittedAt'>): {
  set: Record<string, string>;
  setOnce: Record<string, string>;
} {
  return {
    set: {
      matrix_plan: facts.matrixPlan,
      matrix_plan_status: facts.matrixPlanStatus,
      ...(facts.matrixSubstrate ? { matrix_substrate: facts.matrixSubstrate } : {}),
    },
    setOnce: facts.freeAdmittedAt ? { free_admitted_at: facts.freeAdmittedAt } : {},
  };
}

export interface OwnerPlanSync {
  /** Reads the owner's current plan and writes it to Clerk and PostHog. Never throws; false on any failed write. */
  sync(clerkUserId: string): Promise<boolean>;
  /** Fire-and-forget `sync` for callers that already committed their write. */
  schedule(clerkUserId: string): void;
  /** Resolves once every scheduled sync has settled (shutdown). */
  drain(): Promise<void>;
}

export function createOwnerPlanSync(deps: {
  db: PlatformDB;
  clerk?: ClerkPlanMetadataWriter;
  capture?: OwnerTelemetryCapture;
  log?: Log;
  maxInFlight?: number;
}): OwnerPlanSync {
  const log = deps.log ?? defaultLog;
  const maxInFlight = deps.maxInFlight ?? OWNER_PLAN_SYNC_MAX_IN_FLIGHT;
  // One run per owner at a time; a sync requested meanwhile reruns once after it,
  // so an older read never lands after a newer one on this replica. Capped by maxInFlight.
  const running = new Map<string, { promise: Promise<void>; rerun: boolean }>();

  async function read(clerkUserId: string): Promise<OwnerPlanFacts | null | 'error'> {
    try {
      return await readOwnerPlanFacts(deps.db, clerkUserId);
    } catch (error: unknown) {
      log('plan_read_failed', { error: errorKind(error) });
      return 'error';
    }
  }

  async function write(facts: OwnerPlanFacts): Promise<boolean> {
    let ok = true;
    if (deps.capture) {
      try {
        const { set, setOnce } = ownerPlanPersonProperties(facts);
        // A capture that reports its outcome (the backfill) counts a failed send.
        if (await deps.capture({ event: '$set', distinctId: facts.clerkUserId, set, setOnce }) === false) ok = false;
      } catch (error: unknown) {
        ok = false;
        log('posthog_person_failed', { error: errorKind(error) });
      }
    }
    if (deps.clerk && !await deps.clerk.write(facts)) ok = false;
    return ok;
  }

  /**
   * Writes, then rereads the stored plan and writes again if it changed while
   * the write was in flight. Writers on other replicas or the backfill may
   * finish in any order; whichever finishes last sees the newest row on its
   * reread, so Clerk and PostHog converge to Postgres. Bounded rounds.
   */
  async function sync(clerkUserId: string): Promise<boolean> {
    let facts = await read(clerkUserId);
    for (let round = 0; round < OWNER_PLAN_SYNC_MAX_ROUNDS; round += 1) {
      if (facts === 'error') return false;
      if (facts === null) return true;
      const ok = await write(facts);
      const current = await read(clerkUserId);
      if (current !== 'error' && JSON.stringify(current) === JSON.stringify(facts)) return ok;
      facts = current;
    }
    log('plan_sync_unsettled', { rounds: OWNER_PLAN_SYNC_MAX_ROUNDS });
    return false;
  }

  function schedule(clerkUserId: string): void {
    const current = running.get(clerkUserId);
    if (current) {
      current.rerun = true;
      return;
    }
    if (running.size >= maxInFlight) {
      log('plan_sync_dropped', { inFlight: running.size });
      return;
    }
    const entry = { promise: Promise.resolve(), rerun: false };
    entry.promise = (async () => {
      try {
        do {
          entry.rerun = false;
          await sync(clerkUserId);
        } while (entry.rerun);
      } finally {
        running.delete(clerkUserId);
      }
    })();
    running.set(clerkUserId, entry);
  }

  return {
    sync,
    schedule,
    async drain() {
      await Promise.allSettled([...running.values()].map((entry) => entry.promise));
    },
  };
}

export interface OwnerPlanReconcileResult {
  processed: number;
  failed: number;
  /** Pass as `after` to continue; null once every stored entitlement was visited. */
  next: string | null;
}

/**
 * Backfill and repair: syncs owners with a stored entitlement in Clerk user id
 * order, after `after`, at most `limit` (capped) per call, one at a time.
 * Writing the current facts again is harmless, so a rerun or an overlap with
 * live syncs is idempotent.
 */
export async function reconcileOwnerPlanIdentities(input: {
  db: PlatformDB;
  sync: Pick<OwnerPlanSync, 'sync'>;
  after?: string | null;
  limit: number;
}): Promise<OwnerPlanReconcileResult> {
  const limit = Math.min(Math.max(1, Math.floor(input.limit)), OWNER_PLAN_RECONCILE_MAX_LIMIT);
  await input.db.ready;
  let query = input.db.executor.selectFrom('billing_entitlements').select('clerk_user_id')
    .orderBy('clerk_user_id').limit(limit + 1);
  if (input.after) query = query.where('clerk_user_id', '>', input.after);
  const rows = await query.execute();
  const page = rows.slice(0, limit);
  let failed = 0;
  for (const row of page) {
    if (!await input.sync.sync(row.clerk_user_id)) failed += 1;
  }
  return {
    processed: page.length,
    failed,
    next: rows.length > limit ? page[page.length - 1]!.clerk_user_id : null,
  };
}

export const OWNER_PLAN_BACKFILL_MAX_PAGES = 1_000;

/**
 * Runs `reconcileOwnerPlanIdentities` page after page, at most `maxPages`
 * (capped), and returns the cursor to resume from (null when finished).
 */
export async function runOwnerPlanBackfill(input: {
  db: PlatformDB;
  sync: Pick<OwnerPlanSync, 'sync'>;
  after?: string | null;
  pageSize: number;
  maxPages: number;
  onPage?: (page: OwnerPlanReconcileResult) => void;
}): Promise<OwnerPlanReconcileResult> {
  const maxPages = Math.min(Math.max(1, Math.floor(input.maxPages)), OWNER_PLAN_BACKFILL_MAX_PAGES);
  let after = input.after ?? null;
  let processed = 0;
  let failed = 0;
  for (let page = 0; page < maxPages; page += 1) {
    const result = await reconcileOwnerPlanIdentities({ db: input.db, sync: input.sync, after, limit: input.pageSize });
    processed += result.processed;
    failed += result.failed;
    input.onPage?.(result);
    after = result.next;
    if (after === null) break;
  }
  return { processed, failed, next: after };
}
