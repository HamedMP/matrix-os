import { createPublicKey, verify } from 'node:crypto';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { routePath } from 'hono/route';
import { z } from 'zod/v4';
import { MatrixComputerRuntimeSlotSchema } from '@matrix-os/contracts';
import type { AuthRoutesConfig } from './auth-routes.js';
import { challenge, digest, IDLE_LIMIT, liveSessions, sessionGrant } from './client-sessions.js';
import { accessibleUserMachinePredicate } from './db.js';
import { assertPilotCohortActor, PilotCohortDenied } from './pilot-cohort-access.js';
import { issueSyncJwt, isSyncJwtRefusal, verifySyncJwt } from './sync-jwt.js';

const bytes32 = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const registration = z.strictObject({
  clientId: z.literal('matrixos-cli'), renewable: z.literal(true), kind: z.literal('cli'),
  label: z.string().trim().min(1).max(64).regex(/^[^\p{Cc}]+$/u), publicKey: bytes32,
});
const request = z.strictObject({ sessionId: z.uuid() });
const proof = request.extend({
  nonce: bytes32, signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
  runtimeSlot: MatrixComputerRuntimeSlotSchema,
});

class AccountStatusUnavailable extends Error {
  name = 'AccountStatusUnavailable';
}

const logCategories = ['AccountStatusUnavailable', 'TypeError', 'ZodError', 'TimeoutError', 'DatabaseError'];

async function accountActive(owner: string, secret: string) {
  const response = await fetch('https://api.clerk.com/v1/users/' + encodeURIComponent(owner), {
    headers: { Authorization: 'Bearer ' + secret },
    redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (response.status === 404) return false;
  if (!response.ok) throw new AccountStatusUnavailable('Account status unavailable');
  const user = z.object({ id: z.literal(owner), banned: z.boolean(), locked: z.boolean() }).parse(await response.json());
  return !user.banned && !user.locked;
}

async function renew(config: AuthRoutesConfig, data: z.infer<typeof proof>, secret: string) {
  const { sessionId, nonce, runtimeSlot, signature } = data;
  const { db } = config;
  const ended = { error: 'session_ended', status: 401 } as const;
  const session = await liveSessions(db, Date.now()).selectAll().where('id', '=', sessionId).executeTakeFirst();
  if (!session) return ended;
  const owner = session.clerk_user_id;
  const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: session.public_key }, format: 'jwk' });
  const message = JSON.stringify(['matrix-session-renew-v1', new URL(config.platformUrl).origin, sessionId, nonce, runtimeSlot]);
  if (!verify(null, Buffer.from(message), key, Buffer.from(signature, 'base64url'))) return ended;
  assertPilotCohortActor(config.pilotCohortPolicy ?? { status: 'disabled' }, owner);
  const pending = await db.executor.selectFrom('client_session_challenges').select('expires_at')
    .where('session_id', '=', sessionId).where('nonce_hash', '=', digest(nonce)).executeTakeFirst();
  if (!pending || pending.expires_at <= Date.now()) return { error: 'challenge_expired', status: 400 } as const;
  const active = await accountActive(owner, secret);
  return db.transaction(async trx => {
    const row = await trx.executor.selectFrom('client_sessions').where('id', '=', sessionId)
      .selectAll().forUpdate().executeTakeFirst();
    if (!row || row.revoked_at !== null || row.public_key !== session.public_key || row.clerk_user_id !== owner) return ended;
    const used = await trx.executor.deleteFrom('client_session_challenges')
      .where('session_id', '=', sessionId).where('nonce_hash', '=', digest(nonce)).returning('expires_at').executeTakeFirst();
    if (!active) {
      await trx.executor.updateTable('client_sessions').set({ revoked_at: Date.now(), revoked_reason: 'inactive' })
        .where('id', '=', sessionId).execute();
      return ended;
    }
    // Keep access stable through issuance. Sleeping computers can still be woken.
    const machine = await trx.executor.selectFrom('user_machines').select('handle')
      .where(accessibleUserMachinePredicate(owner)).where('runtime_slot', '=', runtimeSlot)
      .where('activation_state', '=', 'authorized').where('deleted_at', 'is', null)
      .forShare().executeTakeFirst();
    const now = Date.now();
    if (Math.min(row.idle_expires_at, row.max_expires_at) <= now) return ended;
    if (!used || used.expires_at <= now) return { error: 'challenge_expired', status: 400 } as const;
    if (!machine) return { error: 'computer_unavailable', status: 404 } as const;
    const idle = Math.min(now + IDLE_LIMIT, row.max_expires_at);
    const grant = sessionGrant({ ...row, idle_expires_at: idle }, now);
    const jwt = await issueSyncJwt({
      ...grant.claims, secret: config.jwtSecret, clerkUserId: owner, handle: machine.handle,
      runtimeSlot, gatewayUrl: config.gatewayUrlForHandle(machine.handle), sessionProvenance: 'clerk-device',
    });
    await trx.executor.updateTable('client_sessions').where('id', '=', sessionId)
      .set({ last_renewed_at: now, idle_expires_at: idle }).execute();
    return { value: { ...grant.metadata, accessToken: jwt.token, expiresAt: jwt.expiresAt,
      userId: owner, handle: machine.handle, runtimeSlot } };
  });
}

async function actor(c: Context, config: AuthRoutesConfig) {
  const authorization = c.req.header('authorization');
  if (!authorization?.startsWith('Bearer ')) return null;
  const bearer = authorization.slice(7);
  const clerk = await config.clerkAuth?.verify(bearer);
  if (clerk?.authenticated && clerk.userId) return { owner: clerk.userId, sid: undefined };
  try {
    const claims = await verifySyncJwt(bearer, { secret: config.jwtSecret, db: config.db, clockTolerance: 0 });
    // Legacy derived tokens can retain a provenance label. Never grant them
    // device-management authority from that label alone.
    if (!claims.sid || claims.session_provenance !== 'clerk-device') return null;
    return { owner: claims.sub, sid: claims.sid };
  } catch (error) {
    if (!isSyncJwtRefusal(error)) throw error;
    return null;
  }
}

async function jsonBody(c: Context) {
  try {
    return await c.req.json();
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

export function registerClientSessions(parent: Hono, config: AuthRoutesConfig, secret: string,
  ip: (c: Context) => string, limit: { check: (key: string) => boolean }) {
  const app = new Hono();
  app.onError((error, c) => {
    if (error instanceof PilotCohortDenied) return c.json({ error: 'session_ended' }, 401);
    // Only static categories and the registered route. Driver errors and request paths can include private data.
    const kind = logCategories.find(name => name === error.name) ?? 'Error';
    console.error('[client-sessions] request failed', routePath(c), kind);
    return c.json({ error: 'unavailable' }, 503);
  });
  app.use('/api/auth/session*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (!limit.check('ip:' + ip(c))) return c.json({ error: 'rate_limited' }, 429);
    await next();
  });
  app.post('/api/auth/session/challenge', bodyLimit({ maxSize: 1024 }), async c => {
    const parsed = request.safeParse(await jsonBody(c));
    if (!parsed.success) return c.json({ error: 'invalid_request' }, 400);
    const id = parsed.data.sessionId;
    if (!limit.check('sid:' + id)) return c.json({ error: 'rate_limited' }, 429);
    return c.json({ nonce: await challenge(config.db, id) });
  });
  app.post('/api/auth/session/renew', bodyLimit({ maxSize: 4096 }), async c => {
    const parsed = proof.safeParse(await jsonBody(c));
    if (!parsed.success) return c.json({ error: 'invalid_request' }, 400);
    if (!limit.check('sid:' + parsed.data.sessionId)) return c.json({ error: 'rate_limited' }, 429);
    const result = await renew(config, parsed.data, secret);
    if ('error' in result) return c.json({ error: result.error }, result.status);
    return c.json(result.value);
  });
  app.get('/api/auth/sessions', async c => {
    const user = await actor(c, config);
    if (!user) return c.json({ error: 'unauthorized' }, 401);
    if (!limit.check('user:' + user.owner)) return c.json({ error: 'rate_limited' }, 429);
    const rows = await liveSessions(config.db, Date.now()).where('clerk_user_id', '=', user.owner)
      .select(['id', 'kind', 'label', 'created_at', 'last_renewed_at']).limit(20).execute();
    return c.json({ sessions: rows.map(r => ({
      ...r, created_at: Number(r.created_at), last_renewed_at: Number(r.last_renewed_at), current: r.id === user.sid,
    })) });
  });
  app.delete('/api/auth/sessions/:id', bodyLimit({ maxSize: 1024 }), async c => {
    const id = z.uuid().safeParse(c.req.param('id'));
    if (!id.success) return c.json({ error: 'invalid_request' }, 400);
    const user = await actor(c, config);
    if (!user) return c.json({ error: 'unauthorized' }, 401);
    if (!limit.check('user:' + user.owner)) return c.json({ error: 'rate_limited' }, 429);
    const result = await config.db.executor.updateTable('client_sessions')
      .where('clerk_user_id', '=', user.owner).where('id', '=', id.data).where('revoked_at', 'is', null)
      .set({ revoked_at: Date.now(), revoked_reason: 'sign_out' })
      .returning('id').executeTakeFirst();
    if (!result) return c.json({ error: 'not_found' }, 404);
    return c.body(null, 204);
  });
  parent.route('/', app);
}
