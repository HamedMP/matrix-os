import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  CampaignCreateSchema,
  CampaignIdSchema,
  CampaignPatchSchema,
  FreeAiPolicyPatchSchema,
} from '@matrix-os/contracts/growth';
import type { PlatformDB } from '../db.js';
import { timingSafeTokenEquals } from '../platform-token.js';
import { backfillCampaignFromLedger } from './campaign-claim.js';
import { createCampaign, getCampaign, listCampaigns, patchCampaign } from './campaign-repository.js';
import { getFreeAiPolicy, patchFreeAiPolicy } from './free-ai-policy.js';
import type { GrowthGates } from './flags.js';
import { growthError } from './waitlist-routes.js';

/**
 * Campaign and free AI policy operator API (spec 2793 §8, R-CR-1..4): operator
 * bearer (the platform secret, as the free-tier operator routes), 4 KiB bodies,
 * revision-checked writes (409 returns the current row).
 */
const BODY_LIMIT = 4 * 1024;
const MIN_SECRET = 16;

async function readJson(c: { req: { json(): Promise<unknown> } }): Promise<unknown> {
  try { return await c.req.json(); } catch (error: unknown) {
    void error;
    return undefined;
  }
}

export function createCampaignOperatorRoutes(deps: { db: PlatformDB; operatorSecret: string; gates: GrowthGates; now?: () => Date }): Hono {
  const app = new Hono();
  const now = deps.now ?? (() => new Date());
  const limit = bodyLimit({ maxSize: BODY_LIMIT, onError: (c) => growthError(c, 400, 'invalid_request') });

  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (deps.operatorSecret.length < MIN_SECRET) return growthError(c, 503, 'unavailable');
    const authorization = c.req.header('authorization');
    const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : undefined;
    if (!timingSafeTokenEquals(token, deps.operatorSecret)) return growthError(c, 401, 'unauthorized');
    // Not gated by growth-starter-campaigns: with the switch off, operators must still be able to inspect and clear the policy.
    return next();
  });
  app.onError((error, c) => {
    console.error('[growth] campaign operator route failed', error instanceof Error ? error.name : 'unknown');
    return growthError(c, 503, 'unavailable');
  });

  app.get('/campaigns', async (c) => c.json({ campaigns: await listCampaigns(deps.db) }));

  app.post('/campaigns', limit, async (c) => {
    const parsed = CampaignCreateSchema.safeParse(await readJson(c));
    if (!parsed.success) return growthError(c, 400, 'invalid_request');
    const campaign = await createCampaign(deps.db, { ...parsed.data, updatedBy: 'operator', at: now() });
    return c.json(campaign, 201);
  });

  app.patch('/campaigns/:id', limit, async (c) => {
    const id = CampaignIdSchema.safeParse(c.req.param('id'));
    const patch = CampaignPatchSchema.safeParse(await readJson(c));
    if (!id.success || !patch.success) return growthError(c, 400, 'invalid_request');
    const result = await patchCampaign(deps.db, { campaignId: id.data, patch: patch.data, updatedBy: 'operator', at: now() });
    if (result.kind === 'ok') return c.json(result.campaign);
    if (result.kind === 'conflict') return c.json({ error: 'Changed by someone else', code: 'conflict', current: result.current }, 409);
    if (result.kind === 'invalid') return growthError(c, 400, 'invalid_request');
    return growthError(c, 404, 'not_found');
  });

  app.post('/campaigns/:id/backfill', limit, async (c) => {
    const id = CampaignIdSchema.safeParse(c.req.param('id'));
    if (!id.success || !await getCampaign(deps.db, id.data)) return growthError(c, 404, 'not_found');
    return c.json({ backfilled: await backfillCampaignFromLedger(deps.db, id.data) });
  });

  app.get('/free-ai-policy', async (c) => c.json(await getFreeAiPolicy(deps.db.executor)));

  app.patch('/free-ai-policy', limit, async (c) => {
    const patch = FreeAiPolicyPatchSchema.safeParse(await readJson(c));
    if (!patch.success) return growthError(c, 400, 'invalid_request');
    if (patch.data.starterCampaignId && (await getCampaign(deps.db, patch.data.starterCampaignId))?.audience !== 'free') {
      return growthError(c, 400, 'invalid_request');
    }
    const updated = await patchFreeAiPolicy(deps.db, { ...patch.data, updatedBy: 'operator', at: now() });
    if (!updated) return c.json({ error: 'Changed by someone else', code: 'conflict', current: await getFreeAiPolicy(deps.db.executor) }, 409);
    return c.json(updated);
  });

  return app;
}
