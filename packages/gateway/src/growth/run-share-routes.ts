import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  GROWTH_ERROR_MESSAGES,
  RunRefSchema,
  RunShareIdSchema,
  RunSharePublishRequestSchema,
  type GrowthErrorCode,
  type RunSharePublished,
  type RunSharePublishRequest,
  type RunShareReview,
  type RunShareSnapshot,
} from '@matrix-os/contracts/growth';
import type { TerminalAgentServices } from '../terminal-agent/services.js';
import type { MilestoneOutbox } from './milestone-outbox.js';
import { GrowthPlatformError, type GrowthPlatformClient } from './platform-client.js';
import { RestrictedMaterialError } from './run-scrub.js';
import { buildRunSnapshot, knownPrivateWords } from './run-snapshot.js';

/**
 * "Share what it did" (spec 2793 R-SHR-1..3, §8): owner-only gateway routes.
 * Preview builds and scrubs the snapshot on this computer and keeps it for the
 * review (bounded: 32 previews, 30 min). Publish sends exactly the reviewed
 * snapshot, minus the steps the owner removed, to the platform; nothing is
 * public before that. Revoke is immediate (the page answers 404 at once).
 */
const PREVIEW_TTL_MS = 30 * 60_000;
const MAX_PREVIEWS = 32;
const HISTORY_LINES = 400;

type OwnerCheck = (c: Parameters<typeof import('../request-principal.js').requireRequestPrincipal>[0]) => boolean;

function failure(code: GrowthErrorCode) {
  return { error: GROWTH_ERROR_MESSAGES[code], code };
}

const reviewFailures = {
  invalid_request: [400, 'invalid_request'],
  forbidden: [403, 'forbidden'],
  not_found: [404, 'not_found'],
  conflict: [409, 'conflict'],
  capacity: [409, 'forbidden'],
  unavailable: [503, 'unavailable'],
} as const;
export type RunShareReviewFailure = keyof typeof reviewFailures;
type ReviewResult<T> = { ok: true; result: T } | { ok: false; code: RunShareReviewFailure };

export interface RunShareReviewService {
  preview(runRef: string): Promise<ReviewResult<RunShareReview>>;
  publish(runRef: string, request: RunSharePublishRequest, reviewId?: string): Promise<ReviewResult<RunSharePublished>>;
}

interface PendingReview {
  at: number;
  reviewId: string;
  snapshot: RunShareSnapshot;
  ambiguousLegacy: boolean;
  legacy: boolean;
  publishing: boolean;
}

export interface ProductAnalytics {
  capture(event: string, properties: Record<string, string | number | boolean>): void;
}

export function registerRunShareRoutes(input: {
  app: Hono<any>;
  owner: OwnerCheck;
  milestones: MilestoneOutbox;
  platform: GrowthPlatformClient | undefined;
  terminals: Partial<Pick<TerminalAgentServices, 'verbs'>> | null | undefined;
  homePath: string;
  log: (message: string) => void;
  /** Composer `gateway.productAnalytics` port: enums, counts and booleans only. */
  analytics?: () => ProductAnalytics | null;
  now?: () => number;
}): RunShareReviewService {
  const now = input.now ?? Date.now;
  const previews = new Map<string, PendingReview>();
  const limit = bodyLimit({ maxSize: 2 * 1024, onError: (c) => c.json(failure('invalid_request'), 400) });

  function remember(runRef: string, snapshot: RunShareSnapshot, legacy: boolean): ReviewResult<RunShareReview> {
    const at = now();
    for (const [key, value] of previews) {
      if (!value.publishing && at - value.at > PREVIEW_TTL_MS) previews.delete(key);
    }
    const previous = previews.get(runRef);
    if (previous?.publishing) return { ok: false, code: 'conflict' };
    if (!previous && previews.size >= MAX_PREVIEWS) {
      const evictable = [...previews].find(([, value]) => !value.publishing);
      if (!evictable) return { ok: false, code: 'unavailable' };
      previews.delete(evictable[0]);
    }
    const reviewId = randomUUID();
    const ambiguousLegacy = previous === undefined ? false
      : previous.ambiguousLegacy || JSON.stringify(previous.snapshot) !== JSON.stringify(snapshot);
    previews.delete(runRef);
    previews.set(runRef, { at, reviewId, snapshot, ambiguousLegacy, legacy, publishing: false });
    return { ok: true, result: { runRef, reviewId, snapshot } };
  }

  async function preview(runRef: string, legacy = false): Promise<ReviewResult<RunShareReview>> {
    try {
      const run = await input.milestones.findRun(runRef);
      if (!run) return { ok: false, code: 'not_found' };
      if (!input.terminals?.verbs) return { ok: false, code: 'unavailable' };
      const read = await input.terminals.verbs.read({ workspaceId: run.workspaceId, tabId: run.tabId }, { lines: HISTORY_LINES });
      const words = await knownPrivateWords(input.homePath);
      const snapshot = buildRunSnapshot({
        history: `${read.history}\n${read.screen}`, harness: run.harness, durationSeconds: run.durationSeconds, ...words,
      });
      return snapshot ? remember(runRef, snapshot, legacy) : { ok: false, code: 'not_found' };
    } catch (error: unknown) {
      if (error instanceof RestrictedMaterialError) return { ok: false, code: 'forbidden' };
      input.log(`[growth] run share preview failed: ${error instanceof Error ? error.name : 'unknown'}`);
      return { ok: false, code: 'unavailable' };
    }
  }

  async function publish(runRef: string, request: RunSharePublishRequest, reviewId?: string): Promise<ReviewResult<RunSharePublished>> {
    const review = previews.get(runRef);
    if (!review || now() - review.at > PREVIEW_TTL_MS) return { ok: false, code: 'not_found' };
    if (review.publishing || (reviewId ? reviewId !== review.reviewId : !review.legacy || review.ambiguousLegacy)) {
      return { ok: false, code: 'conflict' };
    }
    const removed = new Set(request.removeSteps);
    const steps = review.snapshot.steps.filter((_, index) => !removed.has(index));
    if (steps.length === 0) return { ok: false, code: 'invalid_request' };
    if (!input.platform?.storeRunShare) return { ok: false, code: 'unavailable' };
    review.publishing = true;
    try {
      const published = await input.platform.storeRunShare({ snapshot: { ...review.snapshot, steps }, showName: request.showName });
      void input.milestones.enqueue({ milestone: 'run_shared', runRef, occurredAt: new Date(now()).toISOString() })
        .catch((error: unknown) => input.log(`[growth] run_shared milestone failed: ${error instanceof Error ? error.name : 'unknown'}`));
      try {
        input.analytics?.()?.capture('matrix_run_share_published', {
          harness: review.snapshot.harness, steps: steps.length, steps_removed: removed.size, show_name: request.showName,
        });
      } catch (error: unknown) {
        input.log(`[growth] run share analytics unavailable: ${error instanceof Error ? error.name : 'unknown'}`);
      }
      return { ok: true, result: published };
    } catch (error: unknown) {
      if (error instanceof GrowthPlatformError && error.status === 409) return { ok: false, code: 'capacity' };
      input.log(`[growth] run share publish failed: ${error instanceof Error ? error.name : 'unknown'}`);
      return { ok: false, code: 'unavailable' };
    } finally {
      // The store may have completed even when its reply is lost. A fresh review
      // is required before another publication attempt.
      previews.delete(runRef);
    }
  }

  input.app.post('/api/agent-runs/:runRef/share', limit, async (c) => {
    if (!input.owner(c)) return c.json(failure('unauthorized'), 401);
    const runRef = RunRefSchema.safeParse(c.req.param('runRef'));
    if (!runRef.success) return c.json(failure('invalid_request'), 400);
    const result = await preview(runRef.data, true);
    if (result.ok) return c.json({ runRef: result.result.runRef, snapshot: result.result.snapshot });
    const [status, code] = reviewFailures[result.code];
    return c.json(failure(code), status);
  });

  input.app.post('/api/agent-runs/:runRef/share/publish', limit, async (c) => {
    if (!input.owner(c)) return c.json(failure('unauthorized'), 401);
    const runRef = RunRefSchema.safeParse(c.req.param('runRef'));
    let raw: unknown;
    try { raw = await c.req.json(); } catch (error: unknown) {
      void error;
      return c.json(failure('invalid_request'), 400);
    }
    const request = RunSharePublishRequestSchema.safeParse(raw);
    if (!runRef.success || !request.success) return c.json(failure('invalid_request'), 400);
    const result = await publish(runRef.data, request.data);
    if (result.ok) return c.json(result.result, 201);
    const [status, code] = reviewFailures[result.code];
    return c.json(failure(code), status);
  });

  input.app.delete('/api/run-shares/:id', limit, async (c) => {
    if (!input.owner(c)) return c.json(failure('unauthorized'), 401);
    const id = RunShareIdSchema.safeParse(c.req.param('id'));
    if (!id.success) return c.json(failure('not_found'), 404);
    if (!input.platform?.revokeRunShare) return c.json(failure('unavailable'), 503);
    try {
      return await input.platform.revokeRunShare(id.data) ? c.body(null, 204) : c.json(failure('not_found'), 404);
    } catch (error: unknown) {
      input.log(`[growth] run share revoke failed: ${error instanceof Error ? error.name : 'unknown'}`);
      return c.json(failure('unavailable'), 503);
    }
  });
  return { preview, publish };
}
