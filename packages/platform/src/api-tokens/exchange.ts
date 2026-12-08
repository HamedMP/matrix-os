import { SignJWT } from 'jose';
import type { ApiAccessKeys } from './access-keys.js';
import {
  API_ACCESS_TTL_SEC, API_TOKEN_AUDIENCE, API_TOKEN_ISSUER, API_VERIFIER_CLOCK_TOLERANCE_SEC, type ApiToken,
} from '@matrix-os/contracts/public-api';

type Signing = Pick<ApiAccessKeys, 'algorithm' | 'signingKey'>;

/**
 * A 5-minute access JWT for one token (spec 2773 S2, K4): `aud=matrix-os-api` with scopes, token id and computers.
 * It never outlives its parent token: expiry is capped so that even with the verifier's clock tolerance it ends
 * when the token does. Returns null when the token ends too soon to issue anything.
 */
export async function issueApiAccessJwt(options: { owner: string; token: ApiToken; now?: number } & (
  { keys: Signing } | { secret: string }
)) {
  const keys = 'keys' in options ? options.keys : localSigningKey(options.secret);
  const now = options.now ?? Math.floor(Date.now() / 1000);
  const parentEnds = Math.floor(Date.parse(options.token.expiresAt) / 1000);
  if (!Number.isFinite(parentEnds)) return null;
  const exp = Math.min(now + API_ACCESS_TTL_SEC, parentEnds - API_VERIFIER_CLOCK_TOLERANCE_SEC);
  if (exp <= now) return null;
  const accessToken = await new SignJWT({
    tid: options.token.id, tname: options.token.name, scp: options.token.scopes, cmp: options.token.computers,
  })
    .setProtectedHeader({ alg: keys.algorithm, typ: 'JWT' })
    .setSubject(options.owner)
    .setIssuer(API_TOKEN_ISSUER)
    .setAudience(API_TOKEN_AUDIENCE)
    .setIssuedAt(now)
    .setExpirationTime(exp)
    .sign(keys.signingKey);
  return { accessToken, expiresAt: exp * 1000, scopes: options.token.scopes, computers: options.token.computers };
}

function localSigningKey(secret: string): Signing {
  if (secret.length < 32) throw new Error('PLATFORM_JWT_SECRET must be at least 32 characters');
  return { algorithm: 'HS256', signingKey: new TextEncoder().encode(secret) };
}
