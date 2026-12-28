import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod/v4';
import { FREE_CAPACITY_FULL_CODE } from '@matrix-os/contracts/free-plan-copy';
import {
  getActiveUserMachineByClerkId,
  upsertOnboardingFirstRun,
  type PlatformDB,
} from './db.js';
import { type JourneyReadinessAnnotation } from './journey.js';
import { createJourneyLoader } from './journey-loader.js';
import { getGuardianState, recordGuardianMilestone } from './database/onboarding-guardian.js';
import { createGuardianJourneyMessageRoutes, loadJourneyGuardianMessage } from './guardian/journey-message-routes.js';
import { AccountOwnerIdSchema } from './account-deletion/owner-id.js';
import { getActivePrebillingIntent } from './prebilling-provisioning-store.js';
import { CustomerVpsError } from './customer-vps-errors.js';
import { AccountDeletionAdmissionError } from './account-deletion/admission.js';
import { RuntimeSlotSchema } from './customer-vps-schema.js';
import { isSyncJwtRefusal, verifySyncJwt } from './sync-jwt.js';
import { neverRegistered } from './substrates/metal-registration-window.js';
import { FREE_CAPACITY_RETRY_AFTER_SECONDS } from './free-tier/provision-free-route.js';
import { errorCodeOf, errorNameOf, logEvent, logOperatorDetail } from './structured-log.js';

export interface JourneyClerkAuth {
  extractToken: (authorization?: string, cookie?: string) => string | null;
  verify: (token: string) => Promise<{ authenticated: boolean; userId?: string | null }>;
}

/**
 * Resolves the journey caller's clerkUserId from either a Clerk session
 * (cookie or bearer — web/mobile) or a platform sync JWT (bearer — CLI, native
 * macOS app). This is the single auth seam every surface shares; the native app
 * consumes it with its keychain sync JWT exactly as the CLI does.
 */
export function createJourneyUserResolver(opts: {
  clerkAuth?: JourneyClerkAuth;
  db?: PlatformDB;
  syncJwtSecret?: string;
}): (c: Context) => Promise<string | null> {
  return async (c: Context): Promise<string | null> => {
    const authorization = c.req.header('authorization');
    const cookie = c.req.header('cookie');
    // 1. Clerk session (cookie or Clerk bearer).
    if (opts.clerkAuth) {
      try {
        const token = opts.clerkAuth.extractToken(authorization, cookie);
        if (token) {
          const result = await opts.clerkAuth.verify(token);
          if (result.authenticated && result.userId) return result.userId;
        }
      } catch (err: unknown) {
        // Expected when the token is a platform sync JWT rather than a Clerk
        // session; fall through to sync-JWT verification below (not an error).
        void err;
      }
    }
    // 2. Platform sync JWT (CLI / native / mobile token paste).
    const bearer = authorization?.toLowerCase().startsWith('bearer ')
      ? authorization.slice(7).trim()
      : undefined;
    if (bearer && opts.syncJwtSecret) {
      try {
        const claims = await verifySyncJwt(bearer, { db: opts.db, secret: opts.syncJwtSecret });
        if (claims.sub) return claims.sub;
      } catch (err: unknown) {
        if (!isSyncJwtRefusal(err)) throw err;
        // Invalid/expired/forged sync JWT → unauthenticated (do not leak why).
        return null;
      }
    }
    return null;
  };
}

const SAFE_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const INTERNAL_BODY_LIMIT = 16 * 1024;
const RETRY_BODY_LIMIT = 1024;
const MILESTONE_BODY_LIMIT = 4096;
const MILESTONE_MAX_FUTURE_SKEW_MS = 5 * 60_000;

const RetryBodySchema = z.object({
  runtimeSlot: RuntimeSlotSchema.optional(),
});

const JourneyQuerySchema = z.object({
  runtimeSlot: RuntimeSlotSchema.optional(),
}).strict();

const FirstRunBodySchema = z.object({
  clerkUserId: z.string().min(1).max(256),
  handle: z.string().regex(SAFE_SLUG),
  completedAt: z.iso.datetime(),
  goal: z.enum(['coding', 'company_brain', 'assistant']).optional(),
  steps: z.record(z.string().max(64), z.unknown()).optional(),
  source: z.enum(['gateway_ws', 'shell_manual']),
});

const GuardianMilestoneBodySchema = z.object({
  handle: z.string().regex(SAFE_SLUG),
  clerkUserId: AccountOwnerIdSchema,
  milestone: z.enum(['first_chat_ok']),
  at: z.iso.datetime(),
});

export interface JourneyRetryResult {
  status: 'started' | 'in_progress';
}

export interface JourneyRoutesOptions {
  db: PlatformDB;
  /** Dual auth: Clerk session cookie / bearer, or platform sync JWT. Returns clerkUserId or null. */
  resolveUserId: (c: Context) => Promise<string | null>;
  /** Triggers a provisioning attempt (billing-checked). Absent when provisioning is unavailable. */
  provisionRuntime?: (clerkUserId: string, runtimeSlot: string) => Promise<void>;
  /** Resumes the immutable checkout-bound intent; never creates a second provisioning identity. */
  resumePrebillingPreparation?: (input: { intentId: string; clerkUserId: string }) => Promise<boolean>;
  /**
   * Verifies the gateway->platform first-run report's per-handle token
   * (constant-time). main.ts supplies
   * `(handle, token) => timingSafeTokenEquals(token, buildPlatformVerificationToken(handle, secret))`.
   * Absent when internal auth is not configured.
   */
  verifyInternalToken?: (handle: string, token: string | undefined) => boolean;
  /**
   * Resolves the clerkUserId that actually owns a handle, so a first-run report
   * cannot advance an arbitrary user's journey: the authenticated gateway may
   * only write for its own owner. Returns null if the handle owner is unknown.
   */
  resolveHandleOwner?: (handle: string) => Promise<string | null>;
  appOrigin: string;
  env?: NodeJS.ProcessEnv;
  maxProvisionAttempts: number;
  settlingWindowMs?: number;
  now?: () => Date;
  /** Optional readiness annotation provider for the ready phase (Phase C wires this). */
  resolveReadiness?: (clerkUserId: string) => Promise<JourneyReadinessAnnotation | undefined>;
  /** Free-plan eligibility (spec 2691); absent when the free tier is not configured. */
  resolveFreePlanEligibility?: (clerkUserId: string, runtimeSlot: string) => Promise<boolean>;
  /**
   * Fails a runtime whose first boot never registered within its window
   * (spec 2691 metal), before the journey is derived, so the owner sees
   * provisioning_failed and can retry where no maintenance worker runs.
   */
  reconcileStaleRuntime?: (clerkUserId: string, runtimeSlot: string) => Promise<unknown>;
}

function applyNoStore(c: Context): void {
  c.header('Cache-Control', 'no-store');
}

const LIVE_MACHINE_STATUSES = new Set(['provisioning', 'recovering', 'running']);
/** One started build per owner in this window; extra clicks or a looping client get 429. */
export const RETRY_PROVISION_MIN_INTERVAL_MS = 30_000;
const RETRY_THROTTLE_MAX_ENTRIES = 10_000;

export function createJourneyRoutes(options: JourneyRoutesOptions): Hono {
  const app = new Hono();
  const now = options.now ?? (() => new Date());
  // Per-owner start times; entries expire after the window and the map is capped.
  const lastRetryStart = new Map<string, number>();

  /** Admits one build start per owner per window. Returns false when throttled. */
  function admitRetryStart(clerkUserId: string): boolean {
    const at = now().getTime();
    const previous = lastRetryStart.get(clerkUserId);
    if (previous !== undefined && at - previous < RETRY_PROVISION_MIN_INTERVAL_MS && at >= previous) return false;
    lastRetryStart.delete(clerkUserId);
    if (lastRetryStart.size >= RETRY_THROTTLE_MAX_ENTRIES) {
      for (const [owner, startedAt] of lastRetryStart) {
        if (at - startedAt >= RETRY_PROVISION_MIN_INTERVAL_MS) lastRetryStart.delete(owner);
      }
      // Still full: drop the oldest insertion (Map preserves insertion order).
      if (lastRetryStart.size >= RETRY_THROTTLE_MAX_ENTRIES) {
        const oldest = lastRetryStart.keys().next().value;
        if (oldest !== undefined) lastRetryStart.delete(oldest);
      }
    }
    lastRetryStart.set(clerkUserId, at);
    return true;
  }

  /** A retry refused before anything started holds back no later retry (the region step, spec 2796). */
  function releaseRetryStart(clerkUserId: string, startedAt: number | undefined): void {
    if (startedAt !== undefined && lastRetryStart.get(clerkUserId) === startedAt) lastRetryStart.delete(clerkUserId);
  }

  async function reconcileStale(clerkUserId: string, runtimeSlot: string): Promise<void> {
    if (!options.reconcileStaleRuntime) return;
    try {
      await options.reconcileStaleRuntime(clerkUserId, runtimeSlot);
    } catch (err: unknown) {
      // The journey still answers from current state; the next read retries.
      logEvent('ERROR', 'journey.stale_runtime_reconcile_failed', { clerkUserId, runtimeSlot, errorName: errorNameOf(err) });
    }
  }

  // Shared with the internal Guardian API so both derive the same phase.
  const buildJourney = createJourneyLoader({
    db: options.db, now, settlingWindowMs: options.settlingWindowMs, maxProvisionAttempts: options.maxProvisionAttempts,
    appOrigin: options.appOrigin, env: options.env, resolveReadiness: options.resolveReadiness,
    resolveFreePlanEligibility: options.resolveFreePlanEligibility,
  });

  app.get('/api/journey', async (c) => {
    applyNoStore(c);
    const clerkUserId = await options.resolveUserId(c);
    if (!clerkUserId) return c.json({ error: 'Unauthorized' }, 401);
    const parsedQuery = JourneyQuerySchema.safeParse(c.req.query());
    if (!parsedQuery.success) return c.json({ error: 'Invalid request' }, 400);
    try {
      await reconcileStale(clerkUserId, parsedQuery.data.runtimeSlot ?? 'primary');
      const journey = await buildJourney(clerkUserId, parsedQuery.data.runtimeSlot);
      // Only the user-facing response carries the help card, never the shared loader.
      const guardianMessage = await loadJourneyGuardianMessage(options.db, clerkUserId, now());
      return c.json(guardianMessage ? { ...journey, guardianMessage } : journey, 200);
    } catch (err: unknown) {
      logOperatorDetail('[journey] state derivation failed', err);
      logEvent('ERROR', 'journey.state_derivation_failed', {
        clerkUserId, errorName: errorNameOf(err), errorCode: errorCodeOf(err),
      });
      return c.json({ error: 'journey_unavailable' }, 503);
    }
  });

  app.route('/', createGuardianJourneyMessageRoutes({
    db: options.db, resolveUserId: options.resolveUserId, applyNoStore, now,
  }));

  app.post('/api/journey/retry-provision', bodyLimit({ maxSize: RETRY_BODY_LIMIT }), async (c) => {
    applyNoStore(c);
    const clerkUserId = await options.resolveUserId(c);
    if (!clerkUserId) return c.json({ error: 'Unauthorized' }, 401);

    // Body is optional; an empty body means "retry the primary slot".
    let body: unknown = {};
    const raw = await c.req.text();
    if (raw.trim().length > 0) {
      try {
        body = JSON.parse(raw);
      } catch (err: unknown) {
        if (!(err instanceof SyntaxError)) throw err;
        return c.json({ error: 'Invalid request' }, 400);
      }
    }
    const parsed = RetryBodySchema.safeParse(body);
    if (!parsed.success) return c.json({ error: 'Invalid request' }, 400);
    const runtimeSlot = parsed.data.runtimeSlot ?? 'primary';
    /** When this request was let past the retry throttle, if it was. */
    let admittedAt: number | undefined;

    if (!options.provisionRuntime && !options.resumePrebillingPreparation) {
      return c.json({ error: 'provisioning_unavailable' }, 503);
    }

    try {
      await reconcileStale(clerkUserId, runtimeSlot);
      // Converge on an in-flight attempt rather than starting a duplicate (FR-028).
      const existing = await getActiveUserMachineByClerkId(options.db, clerkUserId, runtimeSlot);
      if (existing && LIVE_MACHINE_STATUSES.has(existing.status)) {
        return c.json({ status: 'in_progress', journey: await buildJourney(clerkUserId, runtimeSlot) }, 200);
      }
      if (existing?.status === 'failed') {
        // Retrying retires the failed row and its server: never for a computer that ran.
        if (!neverRegistered(existing)) return c.json({ error: 'support_required' }, 409);
        // The attempt ceiling is the provisioner's: a free metal row's count does
        // not bind a paid build that replaces it.
      }
      const prebillingIntent = await getActivePrebillingIntent(options.db, clerkUserId, runtimeSlot);
      if (prebillingIntent) {
        if (!options.resumePrebillingPreparation) {
          return c.json({ error: 'provisioning_unavailable' }, 503);
        }
        const resumed = await options.resumePrebillingPreparation({
          intentId: prebillingIntent.id,
          clerkUserId,
        });
        if (!resumed) return c.json({ error: 'provisioning_unavailable' }, 503);
        return c.json({ status: 'started', journey: await buildJourney(clerkUserId, runtimeSlot) }, 200);
      }
      if (!options.provisionRuntime) {
        return c.json({ error: 'provisioning_unavailable' }, 503);
      }
      if (!admitRetryStart(clerkUserId)) {
        c.header('Retry-After', String(Math.ceil(RETRY_PROVISION_MIN_INTERVAL_MS / 1000)));
        return c.json({ error: 'retry_throttled' }, 429);
      }
      admittedAt = lastRetryStart.get(clerkUserId);
      await options.provisionRuntime(clerkUserId, runtimeSlot);
      return c.json({ status: 'started', journey: await buildJourney(clerkUserId, runtimeSlot) }, 200);
    } catch (err: unknown) {
      if (err instanceof AccountDeletionAdmissionError) return c.json({ error: 'account_deletion_pending' }, 409);
      if (err instanceof CustomerVpsError) {
        if (err.code === 'billing_required') return c.json({ error: 'billing_required' }, 402);
        if (err.code === 'retry_exhausted') return c.json({ error: 'retry_exhausted' }, 409);
        if (err.code === 'support_required') return c.json({ error: 'support_required' }, 409);
        // An App Store plan bought without a region: the app asks for one, then retries at once (spec 2796).
        if (err.code === 'region_required') {
          releaseRetryStart(clerkUserId, admittedAt);
          return c.json({ error: 'region_required' }, 409);
        }
        if (err.code === 'retry_throttled') return c.json({ error: 'retry_throttled' }, 429);
        if (err.code === 'free_capacity_full') {
          // Same code as POST /api/auth/provision-runtime, so every client shows the capacity message.
          c.header('Retry-After', FREE_CAPACITY_RETRY_AFTER_SECONDS);
          return c.json({ error: FREE_CAPACITY_FULL_CODE }, 503);
        }
      }
      logOperatorDetail('[journey] retry-provision failed', err);
      logEvent('ERROR', 'journey.retry_provision_failed', {
        clerkUserId, runtimeSlot, errorName: errorNameOf(err), errorCode: errorCodeOf(err),
      });
      return c.json({ error: 'provisioning_unavailable' }, 503);
    }
  });

  app.post('/internal/first-run', bodyLimit({ maxSize: INTERNAL_BODY_LIMIT }), async (c) => {
    applyNoStore(c);
    // Per-handle internal auth: the gateway presents the same derived token it
    // uses for every platform->VPS internal call, scoped to its own handle.
    const handle = c.req.header('x-matrix-handle');
    const authHeader = c.req.header('authorization');
    const token = authHeader?.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : undefined;
    if (!handle || !options.verifyInternalToken || !options.verifyInternalToken(handle, token)) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    let body: unknown;
    try {
      body = await c.req.json();
    } catch (err: unknown) {
      if (err instanceof SyntaxError) return c.json({ error: 'Invalid request' }, 422);
      throw err;
    }
    const parsed = FirstRunBodySchema.safeParse(body);
    if (!parsed.success) return c.json({ error: 'Invalid request' }, 422);

    // The authenticated handle must own the reported completion.
    if (parsed.data.handle !== handle) {
      return c.json({ error: 'Invalid request' }, 422);
    }

    // Bind the submitted clerkUserId to the authenticated handle: a gateway may
    // only report first-run for its own owner, never advance another user's
    // journey. Missing/mismatched ownership is rejected (generic to the caller).
    if (options.resolveHandleOwner) {
      const owner = await options.resolveHandleOwner(handle);
      if (!owner || owner !== parsed.data.clerkUserId) {
        return c.json({ error: 'Invalid request' }, 403);
      }
    }

    try {
      await upsertOnboardingFirstRun(options.db, {
        clerkUserId: parsed.data.clerkUserId,
        completedAt: parsed.data.completedAt,
        goal: parsed.data.goal ?? null,
        steps: parsed.data.steps ?? {},
        source: parsed.data.source,
      });
      return c.body(null, 204);
    } catch (err: unknown) {
      logOperatorDetail('[journey] first-run upsert failed', err);
      logEvent('ERROR', 'journey.first_run_upsert_failed', {
        clerkUserId: parsed.data.clerkUserId, errorName: errorNameOf(err), errorCode: errorCodeOf(err),
      });
      return c.json({ error: 'first_run_unavailable' }, 503);
    }
  });

  app.post('/internal/guardian/milestone', bodyLimit({ maxSize: MILESTONE_BODY_LIMIT }), async (c) => {
    applyNoStore(c);
    // Same per-handle internal auth as /internal/first-run.
    const handle = c.req.header('x-matrix-handle');
    const authHeader = c.req.header('authorization');
    const token = authHeader?.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : undefined;
    if (!handle || !options.verifyInternalToken || !options.verifyInternalToken(handle, token)) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    let body: unknown;
    try {
      body = await c.req.json();
    } catch (err: unknown) {
      if (err instanceof SyntaxError) return c.json({ error: 'Invalid request' }, 422);
      throw err;
    }
    const parsed = GuardianMilestoneBodySchema.safeParse(body);
    if (!parsed.success || parsed.data.handle !== handle) return c.json({ error: 'Invalid request' }, 422);

    // A gateway may only report milestones for its own owner.
    if (options.resolveHandleOwner) {
      const owner = await options.resolveHandleOwner(handle);
      if (!owner || owner !== parsed.data.clerkUserId) {
        return c.json({ error: 'Invalid request' }, 403);
      }
    }

    try {
      // No guardian row (signed up before the Guardian shipped) is a no-op.
      const state = await getGuardianState(options.db, parsed.data.clerkUserId);
      if (!state) return c.body(null, 204);
      // The gateway clock is not trusted: a time far in the future or before
      // the window started is replaced by server time.
      const serverNow = now().getTime();
      const reported = Date.parse(parsed.data.at);
      const at = reported > serverNow + MILESTONE_MAX_FUTURE_SKEW_MS || reported < Date.parse(state.windowStartedAt)
        ? serverNow : reported;
      await recordGuardianMilestone(options.db, {
        clerkUserId: parsed.data.clerkUserId,
        milestone: parsed.data.milestone,
        at: new Date(at),
      });
      return c.body(null, 204);
    } catch (err: unknown) {
      logEvent('ERROR', 'journey.guardian_milestone_failed', {
        clerkUserId: parsed.data.clerkUserId, milestone: parsed.data.milestone, errorName: errorNameOf(err),
      });
      return c.json({ error: 'milestone_unavailable' }, 503);
    }
  });

  return app;
}
