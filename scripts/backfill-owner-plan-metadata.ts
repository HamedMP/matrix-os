#!/usr/bin/env tsx
/**
 * ENG-520: backfills and repairs owners' plan identity from Postgres (the
 * source of truth): Clerk public metadata (`matrixPlan`, `matrixPlanStatus`,
 * `matrixSubstrate`, `freeAdmittedAt`) and PostHog person properties. Safe to
 * rerun: every write sets the current stored value. Dry run by default.
 *
 *   PLATFORM_DATABASE_URL=... CLERK_SECRET_KEY=... POSTHOG_TOKEN=... \
 *     tsx scripts/backfill-owner-plan-metadata.ts --apply [--page-size 100] [--max-pages 50] [--after user_x]
 */
import { createPostHogErrorTracker } from '../packages/observability/src/index.js';
import { createPlatformDb } from '../packages/platform/src/db.js';
import {
  createClerkPlanMetadataWriter,
  createOwnerPlanSync,
  OWNER_PLAN_RECONCILE_MAX_LIMIT,
  runOwnerPlanBackfill,
} from '../packages/platform/src/owner-plan-identity.js';

function readRequiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function readNumberFlag(name: string, fallback: number): number {
  const index = process.argv.indexOf(name);
  if (index === -1) return fallback;
  const value = Number(process.argv[index + 1]);
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a positive integer`);
  return value;
}

function readAfter(): string | null {
  const index = process.argv.indexOf('--after');
  if (index === -1) return null;
  const value = process.argv[index + 1] ?? '';
  if (!/^user_[A-Za-z0-9]{1,128}$/.test(value)) throw new Error('--after must be a Clerk user id');
  return value;
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const pageSize = Math.min(readNumberFlag('--page-size', 100), OWNER_PLAN_RECONCILE_MAX_LIMIT);
  const maxPages = readNumberFlag('--max-pages', 50);
  const after = readAfter();
  if (!apply) console.log('Dry run: counting owners only. Pass --apply to write Clerk metadata and PostHog person properties.');

  const db = createPlatformDb(readRequiredEnv('PLATFORM_DATABASE_URL'));
  const tracker = apply ? createPostHogErrorTracker({ service: 'matrix-platform' }) : undefined;
  try {
    const sync = apply
      ? createOwnerPlanSync({
        db,
        clerk: createClerkPlanMetadataWriter({ secretKey: readRequiredEnv('CLERK_SECRET_KEY') }),
        ...(tracker?.enabled ? {
          // Awaited by the sync: a capture or flush that fails counts the owner as failed.
          capture: (event) => tracker.captureEvent(event.event, {
            distinctId: event.distinctId,
            ...(event.set ? { set: event.set } : {}),
            ...(event.setOnce ? { setOnce: event.setOnce } : {}),
          }),
        } : {}),
      })
      : { sync: async () => true };
    const result = await runOwnerPlanBackfill({
      db, sync, after, pageSize, maxPages,
      onPage: (page) => console.log(JSON.stringify({ page: page.processed, failed: page.failed, next: page.next })),
    });
    console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', posthog: Boolean(tracker?.enabled), ...result }, null, 2));
    if (result.failed > 0) process.exitCode = 2;
  } finally {
    await tracker?.shutdown();
    await db.destroy();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
