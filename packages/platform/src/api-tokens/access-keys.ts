import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';
import { decodeJwt, jwtVerify, errors } from 'jose';
import {
  API_ACCESS_MAX_JWT_LENGTH, API_TOKEN_AUDIENCE, API_TOKEN_ISSUER, API_VERIFIER_CLOCK_TOLERANCE_SEC,
  ApiAccessClaimsSchema, type ApiAccessClaims,
} from '@matrix-os/contracts/public-api';
import { sql } from 'kysely';
import type { PlatformDB } from '../db.js';
import { ensureApiTokenSchema } from './repository.js';

export type ApiAccessKeys =
  | { algorithm: 'RS256'; signingKey: KeyObject; verificationKey: KeyObject }
  | { algorithm: 'HS256'; signingKey: Uint8Array; verificationKey: Uint8Array };

export function exportApiVerificationKey(keys: ApiAccessKeys | null): string | null {
  return keys?.algorithm === 'RS256'
    ? keys.verificationKey.export({ type: 'spki', format: 'der' }).toString('base64')
    : null;
}

export function readApiAccessKeys(env: NodeJS.ProcessEnv, logError: (error: unknown) => void): ApiAccessKeys | null {
  if (env.PLATFORM_API_SIGNING_KEY !== undefined) {
    try {
      const signingKey = createPrivateKey(env.PLATFORM_API_SIGNING_KEY);
      const bits = signingKey.asymmetricKeyDetails?.modulusLength ?? 0;
      if (signingKey.asymmetricKeyType !== 'rsa' || bits < 2048 || bits > 4096) {
        throw new Error('PLATFORM_API_SIGNING_KEY must be an RSA private key between 2048 and 4096 bits');
      }
      return { algorithm: 'RS256', signingKey, verificationKey: createPublicKey(signingKey) };
    } catch (error: unknown) {
      logError(error);
      return null;
    }
  }
  const local = env.NODE_ENV === 'test' || env.NODE_ENV === 'development'
    || (env.NODE_ENV !== 'production' && env.MATRIX_AUTH_ALLOW_INSECURE_DEV === '1');
  const secret = env.PLATFORM_JWT_SECRET;
  if (!local || env.K_SERVICE || !secret || secret.length < 32) return null;
  const key = new TextEncoder().encode(secret);
  return { algorithm: 'HS256', signingKey: key, verificationKey: key };
}

/** Only for recognizing the credential type. No claims are trusted here. */
export function apiAccessBearer(header: string | undefined): string | undefined {
  const bearer = header?.match(/^Bearer (\S+)$/i)?.[1];
  if (!bearer || bearer.length > API_ACCESS_MAX_JWT_LENGTH || bearer.split('.').length !== 3) return undefined;
  try {
    const { aud } = decodeJwt(bearer);
    return aud === API_TOKEN_AUDIENCE || (Array.isArray(aud) && aud.includes(API_TOKEN_AUDIENCE)) ? bearer : undefined;
  } catch (error: unknown) {
    if (error instanceof errors.JWTInvalid) return undefined;
    throw error;
  }
}

export async function verifyPlatformApiAccessJwt(bearer: string, keys: ApiAccessKeys | null): Promise<ApiAccessClaims | null> {
  if (!keys) return null;
  try {
    const { payload } = await jwtVerify(bearer, keys.verificationKey, {
      issuer: API_TOKEN_ISSUER, audience: API_TOKEN_AUDIENCE, algorithms: [keys.algorithm],
      clockTolerance: API_VERIFIER_CLOCK_TOLERANCE_SEC, requiredClaims: ['exp'],
    });
    const parsed = ApiAccessClaimsSchema.safeParse(payload);
    return parsed.success ? parsed.data : null;
  } catch (error: unknown) {
    if (error instanceof errors.JOSEError) return null;
    throw error;
  }
}

export async function isApiAccessTokenLive(db: PlatformDB, claims: Pick<ApiAccessClaims, 'sub' | 'tid'>): Promise<boolean> {
  await ensureApiTokenSchema(db);
  const live = await sql<{ id: string }>`
    SELECT id FROM api_tokens
    WHERE id = ${claims.tid} AND owner_clerk_id = ${claims.sub} AND revoked_at IS NULL AND expires_at > now()
  `.execute(db.executor);
  return live.rows.length > 0;
}

export async function verifyLiveApiAccessJwt(
  db: PlatformDB,
  bearer: string,
  keys: ApiAccessKeys | null,
): Promise<ApiAccessClaims | null> {
  const claims = await verifyPlatformApiAccessJwt(bearer, keys);
  return claims && await isApiAccessTokenLive(db, claims) ? claims : null;
}
