import { createHash } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { sql } from 'kysely';
import { z } from 'zod/v4';
import { PublicCertificateSchema } from '@matrix-os/contracts/academy';
import { getAccountDeletionAdmission } from '../account-deletion/admission.js';
import type { PlatformDB } from '../db.js';
import { authenticateRuntime } from '../growth/milestone-runtime-routes.js';
import { escapeHtml } from '../html-escaping.js';
import { createBoundedRateLimiter } from '../request-admission.js';

/**
 * Matrix Academy verify pages (spec 2796 §10, Q7). The owner's computer publishes a certificate under a
 * 128-bit random slug (runtime bearer) and revokes it on Make private; the public page shows only the name,
 * track, version, lesson count and date, never the private impact. `no-store` so a revoke is immediate.
 */
export const MAX_PUBLIC_CERTIFICATES_PER_OWNER = 100;
const STORE_BODY_LIMIT = 2 * 1024;
const VIEWS_PER_MINUTE = 60;
const SlugSchema = z.string().regex(/^[A-Za-z0-9_-]{22}$/);

const PAGE_STYLE = `body{font:15px/1.5 system-ui,sans-serif;max-width:560px;margin:64px auto;padding:0 20px;color:#111;text-align:center}
.card{border:1px solid #ddd;border-radius:12px;padding:32px}.over{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#555}
h1{font-size:26px;margin:8px 0}.who{font-size:18px;font-weight:600}.meta{color:#555;font-size:14px}`;
const STYLE_HASH = createHash('sha256').update(PAGE_STYLE).digest('base64');
const SAFE_HEADERS = {
  'Content-Security-Policy': `default-src 'none'; style-src 'sha256-${STYLE_HASH}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  'Cache-Control': 'no-store',
  'CDN-Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
};

function page(title: string, body: string, status = 200): Response {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><style>${PAGE_STYLE}</style></head><body>${body}</body></html>`, {
    status, headers: { 'Content-Type': 'text/html; charset=utf-8', ...SAFE_HEADERS },
  });
}

export function renderCertificatePage(cert: z.infer<typeof PublicCertificateSchema>): string {
  const date = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(cert.issuedAt));
  return `<main class="card"><p class="over">Matrix Academy · Certificate</p><h1>${escapeHtml(cert.trackTitle)}</h1>
<p class="who">${escapeHtml(cert.holderName)}</p><p class="meta">${escapeHtml(date)} · ${cert.lessonCount} verified lessons · v${cert.trackVersion}</p></main>`;
}

function fail(c: Context, status: 400 | 401 | 404 | 409 | 503, code: string): Response {
  return c.json({ error: code === 'unavailable' ? 'Service unavailable' : 'Request refused', code }, status);
}

/** `MATRIX_ACADEMY_CERTIFICATES` installs the pages only when explicitly `on`; unset or anything else is off. */
export function academyCertificatesInstalled(env: Readonly<Record<string, string | undefined>>): boolean {
  return env.MATRIX_ACADEMY_CERTIFICATES?.trim().toLowerCase() === 'on';
}

export interface AcademyCertificateRouteDeps {
  db: PlatformDB;
  platformSecret: string;
  /** The installed capability (env switch). Default off. */
  installed: () => boolean;
  /** The owner's `studio_v2_academy` rollout. Publishing and the public page need both; a failure reads as off. */
  academyOn: (clerkUserId: string) => Promise<boolean>;
}

/**
 * Publishing and the public page need the capability AND the owner's Academy rollout; otherwise publish answers
 * 503 and the page 404. Revocation (DELETE) always works for the authenticated owner, so turning Academy off
 * never strands a public page.
 */
export function createAcademyCertificateRoutes(deps: AcademyCertificateRouteDeps): Hono {
  const app = new Hono();
  const viewLimiter = createBoundedRateLimiter(VIEWS_PER_MINUTE);
  const rolledOut = async (clerkUserId: string): Promise<boolean> => {
    try {
      return await deps.academyOn(clerkUserId);
    } catch (error: unknown) {
      console.warn('[academy] flag lookup failed', error instanceof Error ? error.name : 'unknown');
      return false;
    }
  };

  app.put('/internal/academy/runtimes/:handle/certificates/:slug',
    bodyLimit({ maxSize: STORE_BODY_LIMIT, onError: (c) => fail(c, 400, 'invalid_request') }), async (c) => {
      try {
        if (!deps.installed()) return fail(c, 503, 'unavailable');
        const machine = await authenticateRuntime(c, deps.db, deps.platformSecret);
        if (!machine || !(await getAccountDeletionAdmission(deps.db, machine.clerkUserId)).newWorkAllowed) return fail(c, 401, 'unauthorized');
        if (!(await rolledOut(machine.clerkUserId))) return fail(c, 503, 'unavailable');
        const slug = SlugSchema.safeParse(c.req.param('slug'));
        let raw: unknown;
        try { raw = await c.req.json(); } catch (error: unknown) {
          console.warn('[academy] certificate body unreadable', error instanceof Error ? error.name : 'unknown');
          return fail(c, 400, 'invalid_request');
        }
        const cert = PublicCertificateSchema.safeParse(raw);
        if (!slug.success || !cert.success) return fail(c, 400, 'invalid_request');
        const stored = await deps.db.transaction(async (trx) => {
          // One owner's publishes are serialised so the cap holds under concurrency.
          await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`academy-certs:${machine.clerkUserId}`}, 0))`.execute(trx.executor);
          const active = await trx.executor.selectFrom('academy_public_certificates').select(sql<string>`count(*)`.as('count'))
            .where('clerk_user_id', '=', machine.clerkUserId).executeTakeFirstOrThrow();
          if (Number(active.count) >= MAX_PUBLIC_CERTIFICATES_PER_OWNER) return false;
          await trx.executor.insertInto('academy_public_certificates').values({
            slug: slug.data, clerk_user_id: machine.clerkUserId, holder_name: cert.data.holderName, track_title: cert.data.trackTitle,
            track_version: cert.data.trackVersion, lesson_count: cert.data.lessonCount, issued_at: cert.data.issuedAt,
          }).onConflict((oc) => oc.column('slug').doNothing()).execute();
          return true;
        });
        return stored ? c.body(null, 204) : fail(c, 409, 'too_many');
      } catch (error: unknown) {
        console.error('[academy] certificate store failed', error instanceof Error ? error.name : 'unknown');
        return fail(c, 503, 'unavailable');
      }
    });

  app.delete('/internal/academy/runtimes/:handle/certificates/:slug',
    bodyLimit({ maxSize: STORE_BODY_LIMIT, onError: (c) => fail(c, 400, 'invalid_request') }), async (c) => {
      try {
        const machine = await authenticateRuntime(c, deps.db, deps.platformSecret);
        if (!machine) return fail(c, 401, 'unauthorized');
        const slug = SlugSchema.safeParse(c.req.param('slug'));
        if (!slug.success) return fail(c, 404, 'not_found');
        const removed = await deps.db.executor.deleteFrom('academy_public_certificates')
          .where('slug', '=', slug.data).where('clerk_user_id', '=', machine.clerkUserId).returning('slug').execute();
        return removed.length > 0 ? c.body(null, 204) : fail(c, 404, 'not_found');
      } catch (error: unknown) {
        console.error('[academy] certificate revoke failed', error instanceof Error ? error.name : 'unknown');
        return fail(c, 503, 'unavailable');
      }
    });

  // Public, GET only; never wakes or fetches the owner's computer.
  app.get('/public/academy/certificates/:slug', async (c) => {
    if (!viewLimiter.check('direct')) return page('Slow down', '<main><h1>Too many requests</h1><p>Try again in a minute.</p></main>', 429);
    const notFound = () => page('Not found', '<main><h1>This certificate is not available</h1><p>Its owner may have made it private.</p></main>', 404);
    const slug = SlugSchema.safeParse(c.req.param('slug'));
    if (!slug.success || !deps.installed()) return notFound();
    try {
      const row = await deps.db.executor.selectFrom('academy_public_certificates')
        .select(['clerk_user_id', 'holder_name', 'track_title', 'track_version', 'lesson_count', 'issued_at']).where('slug', '=', slug.data).executeTakeFirst();
      if (!row || !(await rolledOut(row.clerk_user_id))) return notFound();
      const cert = PublicCertificateSchema.safeParse({
        holderName: row.holder_name, trackTitle: row.track_title, trackVersion: row.track_version, lessonCount: row.lesson_count, issuedAt: new Date(row.issued_at).toISOString(),
      });
      if (!cert.success) return notFound();
      return page(`${cert.data.trackTitle} · Matrix Academy`, renderCertificatePage(cert.data));
    } catch (error: unknown) {
      console.error('[academy] certificate page failed', error instanceof Error ? error.name : 'unknown');
      return page('Unavailable', '<main><h1>This page is unavailable right now</h1></main>', 503);
    }
  });

  return app;
}
