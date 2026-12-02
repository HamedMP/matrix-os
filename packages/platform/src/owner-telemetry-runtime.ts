import { setTimeout as delay } from 'node:timers/promises';
import { createPostHogErrorTracker, type PostHogErrorTracker } from '@matrix-os/observability';
import type { PlatformDB } from './db.js';
import {
  createFreeAllowanceExhaustionReporter,
  createFreeRuntimeLifecycleReporter,
  createFreeTierTelemetry,
  type FreeRuntimeLifecycleReporter,
  type FreeTierTelemetry,
} from './free-tier/telemetry.js';
import {
  createClerkPlanMetadataWriter,
  createOwnerPlanSync,
  type OwnerPlanSync,
  type OwnerTelemetryCapture,
} from './owner-plan-identity.js';

/** Shutdown waits at most this long for pending syncs, inside the platform's 10 s shutdown budget. */
export const OWNER_TELEMETRY_SHUTDOWN_WAIT_MS = 3_000;

export interface OwnerTelemetryRuntime {
  telemetry: FreeTierTelemetry;
  planSync: OwnerPlanSync;
  lifecycle: FreeRuntimeLifecycleReporter;
  allowanceExhaustion: ReturnType<typeof createFreeAllowanceExhaustionReporter>;
  shutdown(): Promise<void>;
}

/**
 * Startup composition for ENG-520 owner telemetry: one PostHog client for the
 * free plan events and person properties, and the Clerk metadata writer when
 * `CLERK_SECRET_KEY` is set (otherwise only PostHog is written). Without a
 * PostHog token the capture is a no-op.
 */
export function createOwnerTelemetryRuntime(input: {
  db: PlatformDB;
  env: NodeJS.ProcessEnv;
  tracker?: Pick<PostHogErrorTracker, 'captureEvent' | 'shutdown'>;
}): OwnerTelemetryRuntime {
  const tracker = input.tracker ?? createPostHogErrorTracker({ service: 'matrix-platform', env: input.env });
  const capture: OwnerTelemetryCapture = (event) => {
    void tracker.captureEvent(event.event, {
      distinctId: event.distinctId,
      ...(event.properties ? { properties: event.properties } : {}),
      ...(event.set ? { set: event.set } : {}),
      ...(event.setOnce ? { setOnce: event.setOnce } : {}),
    }).catch((error: unknown) => {
      console.warn(`[posthog] Failed to queue owner event ${event.event}: ${error instanceof Error ? error.name : typeof error}`);
    });
  };
  const telemetry = createFreeTierTelemetry(capture);
  const secretKey = input.env.CLERK_SECRET_KEY;
  const planSync = createOwnerPlanSync({
    db: input.db, capture, ...(secretKey ? { clerk: createClerkPlanMetadataWriter({ secretKey }) } : {}),
  });
  const lifecycle = createFreeRuntimeLifecycleReporter({ db: input.db, telemetry, planSync });
  const allowanceExhaustion = createFreeAllowanceExhaustionReporter({ db: input.db, telemetry });
  let closing: Promise<void> | undefined;
  return {
    telemetry,
    planSync,
    lifecycle,
    allowanceExhaustion,
    shutdown() {
      return closing ??= (async () => {
        // Bounded: a Clerk write still retrying is left to the backfill rather than holding shutdown.
        await Promise.race([
          Promise.allSettled([planSync.drain(), lifecycle.drain(), allowanceExhaustion.drain()]),
          delay(OWNER_TELEMETRY_SHUTDOWN_WAIT_MS, undefined, { ref: false }),
        ]);
        await tracker.shutdown();
      })();
    },
  };
}
