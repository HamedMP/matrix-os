import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod/v4';
import { RuntimeSlotSchema } from '../customer-vps-schema.js';
import { MilestoneReportSchema, type MilestoneReportResponse } from '@matrix-os/contracts/growth';
import { getRunningUserMachineByHandle, type PlatformDB } from '../db.js';
import { buildPlatformRuntimeVerificationToken, timingSafeTokenEquals } from '../platform-token.js';
import { getAccountDeletionAdmission } from '../account-deletion/admission.js';
import type { GrowthGates } from './flags.js';
import { listOwnerMilestones, MilestoneOwnerDeletedError, recordMilestone, recordWeek2ReturnIfDue } from './milestone-repository.js';
import { growthError } from './waitlist-routes.js';

/**
 * Runtime milestone reports (spec 2793 §8): runtime bearer (the platform
 * runtime verification token for this handle, as funded AI uses), the handle
 * must be the bearer's machine, 8 KiB body. Events go to PostHog with the
 * owner's Clerk id, ids and counts only.
 */
export type MilestoneTelemetryEvent = 'matrix_agent_started' | 'matrix_agent_task_completed' | 'matrix_activated' | 'matrix_week2_return';

export interface MilestoneRouteDeps {
  db: PlatformDB;
  platformSecret: string;
  gates: GrowthGates;
  capture?: (event: MilestoneTelemetryEvent, distinctId: string, properties: Record<string, string | number | boolean>) => void;
  /** Runs after the activating report commits (referral rewards, R-REF-2); never inside its transaction. */
  onActivated?: (clerkUserId: string) => void;
  now?: () => Date;
}

const BODY_LIMIT = 8 * 1024;
const HandleSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
/** Reports more than this far from the platform clock are clamped to it. */
const MAX_CLOCK_SKEW_MS = 24 * 3_600_000;

export async function authenticateRuntime(c: Context, db: PlatformDB, platformSecret: string) {
  const handle = HandleSchema.safeParse(c.req.param('handle'));
  if (!handle.success || platformSecret.length < 32) return undefined;
  // The slot picks the runtime when an owner runs several (as the funded AI route does); older
  // gateways send none and mean the primary runtime.
  const slotParam = c.req.query('runtimeSlot');
  const slot = slotParam === undefined ? undefined : RuntimeSlotSchema.safeParse(slotParam);
  if (slot && !slot.success) return undefined;
  const machine = await getRunningUserMachineByHandle(db, handle.data, slot?.data);
  if (!machine || machine.provisioningClass !== 'customer') return undefined;
  const authorization = c.req.header('authorization');
  const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : undefined;
  const expected = buildPlatformRuntimeVerificationToken({
    handle: machine.handle, machineId: machine.machineId, runtimeSlot: machine.runtimeSlot,
  }, platformSecret, machine.runtimeTokenEpoch);
  return timingSafeTokenEquals(token, expected) ? machine : undefined;
}

export function createMilestoneRuntimeRoutes(deps: MilestoneRouteDeps): Hono {
  const app = new Hono();
  const now = deps.now ?? (() => new Date());
  app.get('/internal/growth/runtimes/:handle/milestones', async (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      const machine = await authenticateRuntime(c, deps.db, deps.platformSecret);
      if (!machine || !(await getAccountDeletionAdmission(deps.db, machine.clerkUserId)).newWorkAllowed) {
        return growthError(c, 401, 'unauthorized');
      }
      if (!await deps.gates.enabled('activation', machine.clerkUserId)) return growthError(c, 503, 'unavailable');
      return c.json({ milestones: await listOwnerMilestones(deps.db, machine.clerkUserId) });
    } catch (error: unknown) {
      console.error('[growth] milestone read failed', error instanceof Error ? error.name : 'unknown');
      return growthError(c, 503, 'unavailable');
    }
  });
  app.post('/internal/growth/runtimes/:handle/milestones',
    bodyLimit({ maxSize: BODY_LIMIT, onError: (c) => growthError(c, 400, 'invalid_request') }), async (c) => {
      try {
        const machine = await authenticateRuntime(c, deps.db, deps.platformSecret);
        if (!machine) return growthError(c, 401, 'unauthorized');
        if (!await deps.gates.enabled('activation', machine.clerkUserId)) return growthError(c, 503, 'unavailable');
        let raw: unknown;
        try { raw = await c.req.json(); } catch (error: unknown) {
          void error;
          return growthError(c, 400, 'invalid_request');
        }
        const report = MilestoneReportSchema.safeParse(raw);
        if (!report.success) return growthError(c, 400, 'invalid_request');
        const platformNow = now();
        const reported = Date.parse(report.data.occurredAt);
        const at = Math.abs(reported - platformNow.getTime()) > MAX_CLOCK_SKEW_MS ? platformNow : new Date(reported);
        const result = await recordMilestone(deps.db, {
          clerkUserId: machine.clerkUserId, milestone: report.data.milestone, at, runRef: report.data.runRef, reportedAt: new Date(reported),
          ...(report.data.harness ? { harness: report.data.harness } : {}),
          ...(report.data.durationSeconds === undefined ? {} : { durationSeconds: report.data.durationSeconds }),
        });
        // A retried report replays its saved answer; analytics already counted it once.
        if (result.replayed) {
          const replay: MilestoneReportResponse = {
            milestone: report.data.milestone, firstTime: result.firstTime, activated: result.activated, count: result.count,
          };
          return c.json(replay);
        }
        const props = {
          harness: report.data.harness ?? 'other', first_time: result.firstTime, count: result.count,
          ...(report.data.durationSeconds === undefined ? {} : { duration_seconds: report.data.durationSeconds }),
        };
        if (report.data.milestone === 'agent_started') deps.capture?.('matrix_agent_started', machine.clerkUserId, props);
        if (report.data.milestone === 'agent_task_completed') deps.capture?.('matrix_agent_task_completed', machine.clerkUserId, props);
        if (report.data.milestone === 'active_day') {
          const week2 = await recordWeek2ReturnIfDue(deps.db, { clerkUserId: machine.clerkUserId, at });
          if (week2) deps.capture?.('matrix_week2_return', machine.clerkUserId, { days_after_signup: week2.days });
        }
        if (result.activated) {
          deps.capture?.('matrix_activated', machine.clerkUserId, props);
          deps.onActivated?.(machine.clerkUserId);
        }
        const body: MilestoneReportResponse = {
          milestone: report.data.milestone, firstTime: result.firstTime, activated: result.activated, count: result.count,
        };
        return c.json(body);
      } catch (error: unknown) {
        if (error instanceof MilestoneOwnerDeletedError) return growthError(c, 401, 'unauthorized');
        console.error('[growth] milestone report failed', error instanceof Error ? error.name : 'unknown');
        return growthError(c, 503, 'unavailable');
      }
    });
  return app;
}
