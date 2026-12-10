import { randomInt } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { sql } from 'kysely';
import {
  RUN_SHARE_MAX_ACTIVE,
  RUN_SHARE_MAX_BYTES,
  RunShareIdSchema,
  RunShareSnapshotSchema,
  RunShareStoreRequestSchema,
  type RunSharePublished,
  type RunShareLinks,
  type RunShareSnapshot,
} from '@matrix-os/contracts/growth';
import type { PlatformDB } from '../db.js';
import { createBoundedRateLimiter } from '../request-admission.js';
import type { GrowthGates } from './flags.js';
import { authenticateRuntime } from './milestone-runtime-routes.js';
import { growthError } from './waitlist-routes.js';
import { renderRunSharePage, runShareResponse } from './run-share-page.js';

export { renderRunSharePage } from './run-share-page.js';

/**
 * Public run share pages (spec 2793 R-SHR-3, R-SHR-4, §8). Snapshots arrive
 * scrubbed and reviewed from the owner's computer (runtime bearer, 80 KiB),
 * are stored here (≤ 64 KiB, ≤ 50 active per owner) and served as static HTML
 * under a strict CSP: no script, no VPS fetch, `noindex` unless indexable,
 * `no-store` so a revoke is immediate. 60 views a minute per source.
 */
const STORE_BODY_LIMIT = 80 * 1024;
const BASE62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const VIEWS_PER_MINUTE = 60;

export function newRunShareId(title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '') || 'run';
  let random = '';
  for (let index = 0; index < 10; index += 1) random += BASE62[randomInt(BASE62.length)];
  return `${slug}-${random}`;
}

export type StoreResult = { kind: 'stored'; id: string } | { kind: 'too_many' } | { kind: 'too_large' };

export async function storeRunShare(db: PlatformDB, input: {
  clerkUserId: string; snapshot: RunShareSnapshot; showName: boolean; bylineName: string | null; at: Date;
}): Promise<StoreResult> {
  const json = JSON.stringify(input.snapshot);
  if (Buffer.byteLength(json) > RUN_SHARE_MAX_BYTES) return { kind: 'too_large' };
  return db.transaction(async (trx) => {
    // Serialise one owner's publishes so the active cap holds under concurrency.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`growth-run-shares:${input.clerkUserId}`}, 0))`.execute(trx.executor);
    const active = await trx.executor.selectFrom('growth_run_shares').select(sql<string>`count(*)`.as('count'))
      .where('clerk_user_id', '=', input.clerkUserId).where('revoked_at', 'is', null).executeTakeFirstOrThrow();
    if (Number(active.count) >= RUN_SHARE_MAX_ACTIVE) return { kind: 'too_many' };
    const id = newRunShareId(input.snapshot.title);
    await trx.executor.insertInto('growth_run_shares').values({
      id, clerk_user_id: input.clerkUserId, snapshot: sql`${json}::jsonb`, show_name: input.showName,
      byline_name: input.showName ? input.bylineName : null, ref_code: null, revoked_at: null, created_at: input.at.toISOString(),
    }).execute();
    return { kind: 'stored', id };
  });
}

export async function revokeRunShare(db: PlatformDB, input: { clerkUserId: string; id: string; at: Date }): Promise<boolean> {
  const rows = await db.executor.updateTable('growth_run_shares').set({ revoked_at: input.at.toISOString() })
    .where('id', '=', input.id).where('clerk_user_id', '=', input.clerkUserId).where('revoked_at', 'is', null)
    .returning('id').execute();
  return rows.length > 0;
}

function sourceKey(c: Context, edgeSecret: string | undefined): string {
  const presented = c.req.header('x-matrix-sites-edge');
  if (edgeSecret && presented === edgeSecret) return c.req.header('x-matrix-sites-source')?.slice(0, 64) ?? 'edge';
  return 'direct';
}

export function createRunShareRoutes(deps: {
  db: PlatformDB; platformSecret: string; gates: GrowthGates; edgeSecret?: string; shareOrigin?: string;
  bylineFor?: (clerkUserId: string) => Promise<string | null>; now?: () => Date;
}): Hono {
  const app = new Hono();
  const now = deps.now ?? (() => new Date());
  const viewLimiter = createBoundedRateLimiter(VIEWS_PER_MINUTE);
  const origin = deps.shareOrigin ?? 'https://matrix.page';

  app.get('/internal/growth/runtimes/:handle/run-shares', async (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      const machine = await authenticateRuntime(c, deps.db, deps.platformSecret);
      if (!machine) return growthError(c, 401, 'unauthorized');
      if (!await deps.gates.enabled('runShares', machine.clerkUserId)) return growthError(c, 503, 'unavailable');
      const rows = await deps.db.executor.selectFrom('growth_run_shares')
        .select(['id', 'view_count', sql<string | null>`snapshot->>'title'`.as('title')])
        .where('clerk_user_id', '=', machine.clerkUserId)
        .where('revoked_at', 'is', null)
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc')
        .limit(RUN_SHARE_MAX_ACTIVE)
        .execute();
      const links: RunShareLinks['links'] = rows.map(row => ({
        kind: 'run_page',
        id: row.id,
        title: row.title?.slice(0, 120) || 'Run share',
        access: 'Anyone with the link',
        expiresAt: null,
        views: row.view_count,
      }));
      return c.json({ links });
    } catch (error: unknown) {
      console.warn('[growth] run share list failed', error instanceof Error ? error.name : 'unknown');
      return growthError(c, 503, 'unavailable');
    }
  });

  app.post('/internal/growth/runtimes/:handle/run-shares',
    bodyLimit({ maxSize: STORE_BODY_LIMIT, onError: (c) => growthError(c, 400, 'invalid_request') }), async (c) => {
      try {
        const machine = await authenticateRuntime(c, deps.db, deps.platformSecret);
        if (!machine) return growthError(c, 401, 'unauthorized');
        if (!await deps.gates.enabled('runShares', machine.clerkUserId)) return growthError(c, 503, 'unavailable');
        let raw: unknown;
        try { raw = await c.req.json(); } catch (error: unknown) {
          void error;
          return growthError(c, 400, 'invalid_request');
        }
        const parsed = RunShareStoreRequestSchema.safeParse(raw);
        if (!parsed.success) return growthError(c, 400, 'invalid_request');
        const bylineName = parsed.data.showName && deps.bylineFor ? await deps.bylineFor(machine.clerkUserId) : null;
        const result = await storeRunShare(deps.db, {
          clerkUserId: machine.clerkUserId, snapshot: parsed.data.snapshot, showName: parsed.data.showName, bylineName, at: now(),
        });
        if (result.kind === 'too_many') return growthError(c, 409, 'forbidden');
        if (result.kind === 'too_large') return growthError(c, 400, 'invalid_request');
        const body: RunSharePublished = { id: result.id, url: `${origin}/s/${result.id}` };
        return c.json(body, 201);
      } catch (error: unknown) {
        console.error('[growth] run share store failed', error instanceof Error ? error.name : 'unknown');
        return growthError(c, 503, 'unavailable');
      }
    });

  app.delete('/internal/growth/runtimes/:handle/run-shares/:id',
    bodyLimit({ maxSize: 2 * 1024, onError: (c) => growthError(c, 400, 'invalid_request') }), async (c) => {
      try {
        const machine = await authenticateRuntime(c, deps.db, deps.platformSecret);
        if (!machine) return growthError(c, 401, 'unauthorized');
        const id = RunShareIdSchema.safeParse(c.req.param('id'));
        if (!id.success) return growthError(c, 404, 'not_found');
        return await revokeRunShare(deps.db, { clerkUserId: machine.clerkUserId, id: id.data, at: now() })
          ? c.body(null, 204) : growthError(c, 404, 'not_found');
      } catch (error: unknown) {
        console.error('[growth] run share revoke failed', error instanceof Error ? error.name : 'unknown');
        return growthError(c, 503, 'unavailable');
      }
    });

  // Public page, reached at matrix.page/s/:id through the edge worker. GET only; never fetches the computer.
  app.get('/public/run-shares/:id', async (c) => {
    if (!viewLimiter.check(sourceKey(c, deps.edgeSecret))) {
      return runShareResponse('Slow down', '<main class="share-error"><h1>Too many requests</h1><p>Try again in a minute.</p></main>', false, 429);
    }
    const notFound = () => runShareResponse('Not found', '<main class="share-error"><h1>This page is not available</h1><p>It may have been removed by its owner.</p></main>', false, 404);
    const id = RunShareIdSchema.safeParse(c.req.param('id'));
    if (!id.success) return notFound();
    try {
      if (!await deps.gates.enabled('runShares', 'matrix-platform')) return notFound();
      const row = await deps.db.executor.selectFrom('growth_run_shares')
        .select(['snapshot', 'byline_name', 'show_name', 'created_at', 'ref_code', 'indexable'])
        .where('id', '=', id.data).where('revoked_at', 'is', null).executeTakeFirst();
      if (!row) return notFound();
      const snapshot = RunShareSnapshotSchema.safeParse(typeof row.snapshot === 'string' ? JSON.parse(row.snapshot) : row.snapshot);
      if (!snapshot.success) return notFound();
      void deps.db.executor.updateTable('growth_run_shares').set({ view_count: sql<number>`LEAST(view_count + 1, 2147483647)` })
        .where('id', '=', id.data).execute().catch((error: unknown) => {
          console.warn('[growth] run share view count failed', error instanceof Error ? error.name : 'unknown');
        });
      return runShareResponse(snapshot.data.title, renderRunSharePage({
        snapshot: snapshot.data, bylineName: row.show_name ? row.byline_name : null,
        createdAt: new Date(row.created_at).toISOString(), refCode: row.ref_code,
      }), row.indexable);
    } catch (error: unknown) {
      console.error('[growth] run share page failed', error instanceof Error ? error.name : 'unknown');
      return runShareResponse('Unavailable', '<main class="share-error"><h1>This page is unavailable right now</h1></main>', false, 503);
    }
  });

  return app;
}
