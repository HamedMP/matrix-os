import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DEVICE_APP_CLIENT, DEVICE_APP_SCOPE } from '@matrix-os/contracts/device-app-access';
import { isPilotCohortMember, type PilotCohortPolicy } from '@matrix-os/contracts';
import { SignJWT, jwtVerify } from 'jose';
import { z } from 'zod/v4';
import { getAccountDeletionAdmission, withAccountDeletionAdmission } from './account-deletion/admission.js';
import type { PlatformDB } from './db.js';
import { SYNC_JWT_ISSUER } from './sync-jwt.js';

/**
 * An app's month-long sign-in (spec 2803). The row is the sign-in: every request
 * looks it up, so deleting it ends the sign-in at once. The access token has an
 * audience of its own, which every other verifier on the platform and on the
 * computers refuses.
 */
const ACCESS_AUDIENCE = 'matrix-os-device-app';
const ACCESS_TOKEN_MS = 15 * 60_000;
export const DEVICE_APP_GRANT_MS = 30 * 24 * 60 * 60_000;
export const DEVICE_APP_MAX_PER_PERSON = 20;
/** 32 random bytes, base64url. */
export const DeviceAppRenewalTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

const AccessClaimsSchema = z.object({ sub: z.string().min(1), gid: z.uuid(), exp: z.number().int() });

export interface DeviceAppAccessToken { accessToken: string; expiresAt: number; grantExpiresAt: number; scope: string }
export interface DeviceAppSignIn extends DeviceAppAccessToken { renewalToken: string }
export interface DeviceAppGrant { id: string; clientId: string; createdAt: number; lastUsedAt: number; expiresAt: number }
export interface DeviceAppIdentity { grantId: string; userId: string; scope: string }
export type DeviceAppAuthorization =
  /** Not this kind of token: the ordinary sign-in decides. */
  | { kind: 'other' }
  | { kind: 'refused' }
  | { kind: 'allowed'; identity: DeviceAppIdentity };

export interface DeviceAppGrantsConfig {
  db: PlatformDB;
  jwtSecret: string;
  env?: NodeJS.ProcessEnv;
  pilotCohortPolicy?: PilotCohortPolicy;
  now?: () => number;
}

export type DeviceAppGrants = ReturnType<typeof createDeviceAppGrants>;

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

function claimedAudience(token: string): unknown {
  const payload = token.split('.')[1];
  if (!payload) return undefined;
  try {
    return (JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { aud?: unknown } | null)?.aud;
  } catch (err: unknown) {
    if (err instanceof SyntaxError) return undefined;
    throw err;
  }
}

function isTokenRefusal(err: unknown): boolean {
  return err instanceof Error && 'code' in err && typeof err.code === 'string' && err.code.startsWith('ERR_J');
}

export function createDeviceAppGrants(config: DeviceAppGrantsConfig) {
  const { db } = config;
  const env = config.env ?? process.env;
  const now = config.now ?? (() => Date.now());
  const pilot = config.pilotCohortPolicy ?? { status: 'disabled' as const };
  const signingKey = () => {
    if (config.jwtSecret.length < 32) throw new Error('PLATFORM_JWT_SECRET must be at least 32 characters');
    return new TextEncoder().encode(config.jwtSecret);
  };

  async function accessToken(grant: { id: string; clerk_user_id: string; scope: string; expires_at: number }): Promise<DeviceAppAccessToken> {
    const issuedAt = Math.floor(now() / 1000);
    const grantExpiresAt = Number(grant.expires_at);
    const expiresAt = Math.floor(Math.min(now() + ACCESS_TOKEN_MS, grantExpiresAt) / 1000);
    const token = await new SignJWT({ gid: grant.id })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(grant.clerk_user_id)
      .setIssuer(SYNC_JWT_ISSUER)
      .setAudience(ACCESS_AUDIENCE)
      .setIssuedAt(issuedAt)
      .setExpirationTime(expiresAt)
      .sign(signingKey());
    return { accessToken: token, expiresAt: expiresAt * 1000, grantExpiresAt, scope: grant.scope };
  }

  /** The live sign-in, or null when it ended, ran out, or its account is going away. */
  async function live(grantId: string, userId: string): Promise<DeviceAppIdentity | null> {
    if (!isPilotCohortMember(pilot, userId)) return null;
    await db.ready;
    const row = await db.executor.selectFrom('device_app_grants').select(['id', 'clerk_user_id', 'scope'])
      .where('id', '=', grantId).where('clerk_user_id', '=', userId).where('expires_at', '>', now()).executeTakeFirst();
    if (!row) return null;
    if ((await getAccountDeletionAdmission(db, userId, env, new Date(now()))).runtimeAccess === 'blocked') return null;
    return { grantId: row.id, userId: row.clerk_user_id, scope: row.scope };
  }

  return {
    live,

    async issue(clerkUserId: string): Promise<DeviceAppSignIn> {
      const ts = now();
      const renewalToken = randomBytes(32).toString('base64url');
      const row = {
        id: randomUUID(), clerk_user_id: clerkUserId, client_id: DEVICE_APP_CLIENT, scope: DEVICE_APP_SCOPE,
        renewal_hash: hash(renewalToken), previous_renewal_hash: null,
        created_at: ts, last_used_at: ts, expires_at: ts + DEVICE_APP_GRANT_MS,
      };
      // The account's own lock: a sign-in can neither slip past an account deletion nor past the cap.
      await withAccountDeletionAdmission(db, clerkUserId, async (trx) => {
        await trx.executor.deleteFrom('device_app_grants').where('expires_at', '<=', ts).execute();
        await trx.executor.deleteFrom('device_app_grants').where('id', 'in', (eb) => eb.selectFrom('device_app_grants')
          .select('id').where('clerk_user_id', '=', clerkUserId)
          .orderBy('last_used_at', 'desc').orderBy('id').offset(DEVICE_APP_MAX_PER_PERSON - 1)).execute();
        await trx.executor.insertInto('device_app_grants').values(row).execute();
      }, env);
      return { ...await accessToken(row), renewalToken };
    },

    /**
     * The app names its next renewal token itself and keeps both until it has the
     * answer, so an answer lost on the way is asked for again with the same pair.
     * Any other use of a replaced token ends the sign-in.
     */
    async renew(current: string, next: string): Promise<DeviceAppAccessToken | null> {
      const ts = now();
      const currentHash = hash(current);
      const nextHash = hash(next);
      const row = await db.transaction(async (trx) => {
        const rotated = await trx.executor.updateTable('device_app_grants')
          .set({ renewal_hash: nextHash, previous_renewal_hash: currentHash, last_used_at: ts })
          .where('renewal_hash', '=', currentHash).where('expires_at', '>', ts)
          .returningAll().executeTakeFirst();
        if (rotated) return rotated;
        const ended = await trx.executor.deleteFrom('device_app_grants')
          .where('previous_renewal_hash', '=', currentHash).where('renewal_hash', '<>', nextHash)
          .returning('id').execute();
        if (ended.length) console.warn('[device-app] a replaced renewal token was used; sign-in ended');
        return trx.executor.selectFrom('device_app_grants').selectAll()
          .where('previous_renewal_hash', '=', currentHash).where('renewal_hash', '=', nextHash)
          .where('expires_at', '>', ts).executeTakeFirst();
      });
      if (!row || !await live(row.id, row.clerk_user_id)) return null;
      return accessToken(row);
    },

    /** Signing out in the app. Knowing either renewal token is enough to end the sign-in. */
    async signOut(token: string): Promise<void> {
      await db.ready;
      const tokenHash = hash(token);
      await db.executor.deleteFrom('device_app_grants')
        .where((eb) => eb.or([eb('renewal_hash', '=', tokenHash), eb('previous_renewal_hash', '=', tokenHash)])).execute();
    },

    async list(clerkUserId: string): Promise<DeviceAppGrant[]> {
      await db.ready;
      const rows = await db.executor.selectFrom('device_app_grants')
        .select(['id', 'client_id', 'created_at', 'last_used_at', 'expires_at'])
        .where('clerk_user_id', '=', clerkUserId).where('expires_at', '>', now())
        .orderBy('last_used_at', 'desc').limit(DEVICE_APP_MAX_PER_PERSON).execute();
      return rows.map((row) => ({
        id: row.id, clientId: row.client_id, createdAt: Number(row.created_at),
        lastUsedAt: Number(row.last_used_at), expiresAt: Number(row.expires_at),
      }));
    },

    async end(clerkUserId: string, id: string): Promise<boolean> {
      await db.ready;
      const row = await db.executor.deleteFrom('device_app_grants')
        .where('id', '=', id).where('clerk_user_id', '=', clerkUserId).returning('id').executeTakeFirst();
      return Boolean(row);
    },

    /** Only an Authorization header counts: never a cookie and never a query parameter. */
    async authorize(authorization: string | undefined): Promise<DeviceAppAuthorization> {
      const token = /^Bearer (\S+)$/.exec(authorization ?? '')?.[1];
      if (!token || token.length > 2048 || claimedAudience(token) !== ACCESS_AUDIENCE) return { kind: 'other' };
      try {
        const { payload } = await jwtVerify(token, signingKey(), {
          issuer: SYNC_JWT_ISSUER, audience: ACCESS_AUDIENCE, algorithms: ['HS256'], currentDate: new Date(now()),
        });
        const claims = AccessClaimsSchema.safeParse(payload);
        const identity = claims.success ? await live(claims.data.gid, claims.data.sub) : null;
        return identity ? { kind: 'allowed', identity } : { kind: 'refused' };
      } catch (err: unknown) {
        if (isTokenRefusal(err)) return { kind: 'refused' };
        throw err;
      }
    },
  };
}

/**
 * Ends every app of an account that was signed in up to `upTo`, with the approvals
 * no app has picked up yet. An event that arrives late leaves newer sign-ins alone.
 */
export async function endDeviceAppsOfAccount(db: PlatformDB, clerkUserId: string, upTo: number = Date.now()): Promise<void> {
  await db.transaction(async (trx) => {
    await trx.executor.deleteFrom('device_codes').where('clerk_user_id', '=', clerkUserId)
      .where('app_client', 'is not', null).where('created_at', '<=', upTo).execute();
    await trx.executor.deleteFrom('device_app_grants').where('clerk_user_id', '=', clerkUserId)
      .where('created_at', '<=', upTo).execute();
  });
}
