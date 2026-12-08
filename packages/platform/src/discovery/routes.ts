import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod/v4';
import { RuntimeSlotSchema, SafeHandleSchema } from '../customer-vps-schema.js';
import { getRunningUserMachineByHandle, type PlatformDB } from '../db.js';
import { buildPlatformSyncVerificationToken, timingSafeTokenEquals } from '../platform-token.js';
import type { DiscoveryRelay } from './relay.js';
import { LINK_EXPIRY_DAYS, linkState, type DiscoveryPublicStore } from './store.js';

export const PUBLIC_PREFIX = '/api/discovery/public';
export const SESSION_COOKIE = 'mdisc_rs';
const SLUG = z.string().regex(/^[a-z2-7]{26}$/);
const Email = z.string().trim().toLowerCase().max(254).pipe(z.email());

/** swarm-stub: platform twin of WS-2 featureGate. `discover_public_links` and its parents, from MATRIX_FLAGS. */
export function publicLinksEnabled(env: Readonly<Record<string, string | undefined>>): boolean {
  const entries = (env.MATRIX_FLAGS ?? '').split(',').map((e) => e.trim()).filter(Boolean);
  // Kill switches (`*_kill`) turn on only by explicit name, never through `all` (program D19).
  const on = (flag: string) => !entries.includes(`-${flag}`) && (flag.endsWith('_kill') ? entries.includes(flag) : entries.includes('all') || entries.includes('*') || entries.includes(flag));
  return on('studio_v2') && on('studio_v2_discover') && on('discover_public_links');
}

/** Delivery of the 6-digit code. swarm-stub: the platform mailer / WS-16 Gmail send. */
export interface DiscoveryCodeMailer {
  sendCode(input: { to: string; code: string; slug: string }): Promise<void>;
}

export interface DiscoveryRoutesOptions {
  db: PlatformDB;
  platformSecret: string;
  store: DiscoveryPublicStore;
  relay: DiscoveryRelay;
  mailer: DiscoveryCodeMailer | null;
  env: Readonly<Record<string, string | undefined>>;
  now?: () => Date;
}

const RelayActionSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('mine') }),
  // The hash of the consent card the respondent saw; the host refuses a start on any other card.
  z.strictObject({ action: z.literal('start'), cardHash: z.string().regex(/^[a-f0-9]{64}$/) }),
  z.strictObject({ action: z.literal('decline'), cardHash: z.string().regex(/^[a-f0-9]{64}$/) }),
  z.strictObject({ action: z.literal('get'), sessionId: z.string().max(40) }),
  z.strictObject({ action: z.literal('answer'), sessionId: z.string().max(40), baseRevision: z.number().int().positive(), text: z.string().max(4096) }),
  z.strictObject({ action: z.literal('control'), sessionId: z.string().max(40), baseRevision: z.number().int().positive(), control: z.enum(['pause', 'resume', 'end']) }),
  z.strictObject({ action: z.literal('edit'), sessionId: z.string().max(40), seq: z.number().int().min(1).max(2000), baseRevision: z.number().int().positive(), text: z.string().max(4096) }),
  z.strictObject({ action: z.literal('share'), sessionId: z.string().max(40), baseRevision: z.number().int().positive(), showName: z.boolean(), keepAudio: z.boolean() }),
  z.strictObject({ action: z.literal('delete'), sessionId: z.string().max(40), confirm: z.string().max(16) }),
  z.strictObject({ action: z.literal('nameRequests') }),
  z.strictObject({ action: z.literal('decideName'), requestId: z.string().max(40), decision: z.enum(['revealed', 'declined']) }),
  z.strictObject({ action: z.literal('withdraw'), confirm: z.string().max(16) }),
]);

function clientIp(c: Context): string {
  return c.req.header('cf-connecting-ip')?.trim() || c.req.header('x-real-ip')?.trim() || c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
}

/** CSRF: a public POST must come from this origin (SameSite=Lax is not the only defence). */
function sameOrigin(c: Context): boolean {
  const origin = c.req.header('origin');
  if (!origin) return false;
  try {
    return new URL(origin).host === (c.req.header('x-forwarded-host') ?? c.req.header('host'));
  } catch (error: unknown) {
    if (error instanceof TypeError) return false;
    throw error;
  }
}

async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

/**
 * Public interview links (spec 2790 R6, A3): `/api/discovery/public/<slug>`.
 * Email code (10 min, 5 attempts), then an HttpOnly session cookie scoped to
 * this slug's path. Every action is relayed to the host computer; the platform
 * stores no content and only an HMAC of the email.
 */
export function createDiscoveryPublicRoutes(options: DiscoveryRoutesOptions): Hono {
  const app = new Hono();
  const now = options.now ?? (() => new Date());
  const json = bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: 'payload_too_large' }, 413) });

  async function liveLink(c: Context) {
    const slug = SLUG.safeParse(c.req.param('slug'));
    if (!slug.success) return { error: c.json({ error: 'discovery_link_expired' }, 404) } as const;
    const link = await options.store.getLink(slug.data);
    const state = publicLinksEnabled(options.env) ? linkState(link, now()) : link ? 'paused' : 'expired';
    if (state === 'expired') return { error: c.json({ error: 'discovery_link_expired' }, 404) } as const;
    if (state === 'paused') return { error: c.json({ error: 'unavailable', state: 'paused' }, 503) } as const;
    return { link: link! } as const;
  }

  app.get('/:slug', async (c) => {
    const slug = SLUG.safeParse(c.req.param('slug'));
    const link = slug.success ? await options.store.getLink(slug.data) : undefined;
    const state = !publicLinksEnabled(options.env) ? (link ? 'paused' : 'expired') : linkState(link, now());
    const cookie = getCookie(c, SESSION_COOKIE);
    const [id, secret] = (cookie ?? '').split('.');
    const verified = Boolean(link && state === 'active' && id && secret && (await options.store.readSession(link.slug, id, secret, now())));
    return c.json({ state, verified });
  });

  // `verify` answers the same way whether or not the email is invited (no enumeration).
  app.post('/:slug/verify', json, async (c) => {
    if (!sameOrigin(c)) return c.json({ error: 'forbidden' }, 403);
    const live = await liveLink(c);
    if ('error' in live) return live.error;
    const body = z.strictObject({ email: Email }).safeParse(await readJson(c));
    if (!body.success) return c.json({ error: 'invalid_request' }, 400);
    const at = now();
    const emailHmac = options.store.emailHmac(body.data.email);
    if (!(await options.store.allow(`verify-ip:${clientIp(c)}`, 5, 60_000, at))) return c.json({ error: 'rate_limited' }, 429);
    if (!(await options.store.allow(`verify-link:${live.link.slug}:${emailHmac}`, 20, 3_600_000, at))) return c.json({ error: 'rate_limited' }, 429);
    if (await options.store.allow(`send:${emailHmac}`, 3, 3_600_000, at) && await options.store.allow(`send-programme:${live.link.programme_id}`, 500, 86_400_000, at)) {
      const code = await options.store.issueCode(live.link.slug, emailHmac, at);
      try {
        if (options.mailer) await options.mailer.sendCode({ to: body.data.email, code, slug: live.link.slug });
        else console.warn('[discovery] no code mailer configured; code not sent');
      } catch (error: unknown) {
        console.warn('[discovery] code delivery failed', error instanceof Error ? error.name : 'UnknownError');
      }
    }
    return c.json({ ok: true });
  });

  app.post('/:slug/code', json, async (c) => {
    if (!sameOrigin(c)) return c.json({ error: 'forbidden' }, 403);
    const live = await liveLink(c);
    if ('error' in live) return live.error;
    const body = z.strictObject({ email: Email, code: z.string().regex(/^\d{6}$/) }).safeParse(await readJson(c));
    if (!body.success) return c.json({ error: 'invalid_request' }, 400);
    const at = now();
    if (!(await options.store.checkCode(live.link.slug, options.store.emailHmac(body.data.email), body.data.code, at))) return c.json({ error: 'invalid_code' }, 400);
    const identified = await options.relay.forward(live.link, { action: 'identify', email: body.data.email });
    if (!identified.ok) return c.json({ error: identified.code }, identified.status as 503);
    const participant = z.object({ participantId: z.string().regex(/^dpt_[a-z2-7]{26}$/) }).safeParse(identified.body);
    if (!participant.success) return c.json({ error: 'unavailable' }, 503);
    const session = await options.store.createSession(live.link.slug, participant.data.participantId, at);
    setCookie(c, SESSION_COOKIE, `${session.id}.${session.secret}`, {
      path: `${PUBLIC_PREFIX}/${live.link.slug}`, httpOnly: true, sameSite: 'Lax', maxAge: 4 * 60 * 60,
      secure: options.env.NODE_ENV === 'production' || new URL(c.req.url).protocol === 'https:',
    });
    return c.json({ ok: true });
  });

  app.post('/:slug/rpc', json, async (c) => {
    if (!sameOrigin(c)) return c.json({ error: 'forbidden' }, 403);
    const live = await liveLink(c);
    if ('error' in live) return live.error;
    const [id, secret] = (getCookie(c, SESSION_COOKIE) ?? '').split('.');
    const participantId = id && secret ? await options.store.readSession(live.link.slug, id, secret, now()) : null;
    if (!participantId) return c.json({ error: 'unauthorized' }, 401);
    if (!(await options.store.allow(`rpc:${id}`, 10, 1_000, now()))) return c.json({ error: 'rate_limited' }, 429);
    const action = RelayActionSchema.safeParse(await readJson(c));
    if (!action.success) return c.json({ error: 'invalid_request' }, 400);
    const outcome = await options.relay.forward(live.link, { ...action.data, participantId });
    return outcome.ok ? c.json(outcome.body as object, outcome.status as 200) : c.json({ error: outcome.code }, outcome.status as 503);
  });

  return app;
}

/** Host gateways create, list and pause their links, authenticated by the machine's runtime token. */
export function createDiscoveryInternalRoutes(options: DiscoveryRoutesOptions): Hono {
  const app = new Hono();
  const now = options.now ?? (() => new Date());
  const json = bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ error: 'payload_too_large' }, 413) });

  async function machineFor(c: Context) {
    const handle = SafeHandleSchema.safeParse(c.req.param('handle'));
    const slot = RuntimeSlotSchema.optional().safeParse(c.req.query('runtimeSlot'));
    if (!handle.success || !slot.success) return null;
    const machine = await getRunningUserMachineByHandle(options.db, handle.data, slot.data);
    const bearer = c.req.header('authorization')?.startsWith('Bearer ') ? c.req.header('authorization')!.slice(7) : undefined;
    if (!machine || (machine.provisioningClass !== 'customer' && machine.provisioningClass !== 'owned')) return null;
    const expected = buildPlatformSyncVerificationToken({ handle: machine.handle, machineId: machine.machineId, runtimeSlot: machine.runtimeSlot }, options.platformSecret, machine.runtimeTokenEpoch);
    return timingSafeTokenEquals(bearer, expected) ? machine : null;
  }

  app.post('/links', json, async (c) => {
    const machine = await machineFor(c);
    if (!machine) return c.json({ error: 'unauthorized' }, 401);
    if (!publicLinksEnabled(options.env)) return c.json({ error: 'unavailable' }, 503);
    const body = z.strictObject({
      programmeId: z.string().regex(/^dpg_[a-z2-7]{26}$/),
      interviewId: z.string().regex(/^div_[a-z2-7]{26}$/),
      expiresInDays: z.number().int().min(LINK_EXPIRY_DAYS.min).max(LINK_EXPIRY_DAYS.max).default(LINK_EXPIRY_DAYS.default),
    }).safeParse(await readJson(c));
    if (!body.success) return c.json({ error: 'invalid_request' }, 400);
    const link = await options.store.createLink({ machineId: machine.machineId, handle: machine.handle, ...body.data }, now());
    return c.json({ slug: link.slug, expiresAt: link.expiresAt.toISOString() }, 201);
  });

  app.get('/links', async (c) => {
    const machine = await machineFor(c);
    if (!machine) return c.json({ error: 'unauthorized' }, 401);
    const interviewId = z.string().regex(/^div_[a-z2-7]{26}$/).safeParse(c.req.query('interviewId'));
    if (!interviewId.success) return c.json({ error: 'invalid_request' }, 400);
    const links = await options.store.listLinks(machine.machineId, interviewId.data);
    return c.json({ items: links.map((l) => ({ slug: l.slug, status: linkState(l, now()), expiresAt: new Date(l.expires_at).toISOString() })) });
  });

  app.post('/links/:slug/status', json, async (c) => {
    const machine = await machineFor(c);
    if (!machine) return c.json({ error: 'unauthorized' }, 401);
    const slug = SLUG.safeParse(c.req.param('slug'));
    const body = z.strictObject({ status: z.enum(['active', 'paused', 'revoked']) }).safeParse(await readJson(c));
    if (!slug.success || !body.success) return c.json({ error: 'invalid_request' }, 400);
    return (await options.store.setLinkStatus(machine.machineId, slug.data, body.data.status)) ? c.json({ ok: true }) : c.json({ error: 'not_found' }, 404);
  });

  return app;
}
