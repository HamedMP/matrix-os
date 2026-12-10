import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  GROWTH_ERROR_MESSAGES,
  RunRefSchema,
  RunShareIdSchema,
  RunSharePublishRequestSchema,
  type GrowthErrorCode,
  type RunSharePreview,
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
}): void {
  const now = input.now ?? Date.now;
  const previews = new Map<string, { at: number; snapshot: RunShareSnapshot }>();
  const limit = bodyLimit({ maxSize: 2 * 1024, onError: (c) => c.json(failure('invalid_request'), 400) });

  function remember(runRef: string, snapshot: RunShareSnapshot) {
    for (const [key, value] of previews) if (now() - value.at > PREVIEW_TTL_MS) previews.delete(key);
    previews.delete(runRef);
    previews.set(runRef, { at: now(), snapshot });
    while (previews.size > MAX_PREVIEWS) previews.delete(previews.keys().next().value!);
  }

  input.app.post('/api/agent-runs/:runRef/share', limit, async (c) => {
    if (!input.owner(c)) return c.json(failure('unauthorized'), 401);
    const runRef = RunRefSchema.safeParse(c.req.param('runRef'));
    if (!runRef.success) return c.json(failure('invalid_request'), 400);
    try {
      const run = await input.milestones.findRun(runRef.data);
      if (!run) return c.json(failure('not_found'), 404);
      if (!input.terminals?.verbs) return c.json(failure('unavailable'), 503);
      const read = await input.terminals.verbs.read({ workspaceId: run.workspaceId, tabId: run.tabId }, { lines: HISTORY_LINES });
      const words = await knownPrivateWords(input.homePath);
      const snapshot = buildRunSnapshot({
        history: `${read.history}\n${read.screen}`, harness: run.harness, durationSeconds: run.durationSeconds, ...words,
      });
      if (!snapshot) return c.json(failure('not_found'), 404);
      remember(runRef.data, snapshot);
      const body: RunSharePreview = { runRef: runRef.data, snapshot };
      return c.json(body);
    } catch (error: unknown) {
      if (error instanceof RestrictedMaterialError) return c.json(failure('forbidden'), 403);
      input.log(`[growth] run share preview failed: ${error instanceof Error ? error.name : 'unknown'}`);
      return c.json(failure('unavailable'), 503);
    }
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
    const preview = previews.get(runRef.data);
    if (!preview || now() - preview.at > PREVIEW_TTL_MS) return c.json(failure('not_found'), 404);
    const removed = new Set(request.data.removeSteps);
    const steps = preview.snapshot.steps.filter((_, index) => !removed.has(index));
    if (steps.length === 0) return c.json(failure('invalid_request'), 400);
    if (!input.platform?.storeRunShare) return c.json(failure('unavailable'), 503);
    try {
      const published = await input.platform.storeRunShare({ snapshot: { ...preview.snapshot, steps }, showName: request.data.showName });
      previews.delete(runRef.data);
      void input.milestones.enqueue({ milestone: 'run_shared', runRef: runRef.data, occurredAt: new Date(now()).toISOString() })
        .catch((error: unknown) => input.log(`[growth] run_shared milestone failed: ${error instanceof Error ? error.name : 'unknown'}`));
      input.analytics?.()?.capture('matrix_run_share_published', {
        harness: preview.snapshot.harness, steps: steps.length, steps_removed: removed.size, show_name: request.data.showName,
      });
      return c.json(published, 201);
    } catch (error: unknown) {
      if (error instanceof GrowthPlatformError && error.status === 409) return c.json(failure('forbidden'), 409);
      input.log(`[growth] run share publish failed: ${error instanceof Error ? error.name : 'unknown'}`);
      return c.json(failure('unavailable'), 503);
    }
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
}
