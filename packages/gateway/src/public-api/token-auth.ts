import { createPublicKey, type KeyObject } from "node:crypto";
import { decodeJwt, errors, jwtVerify } from "jose";
import {
  API_ACCESS_MAX_JWT_LENGTH, API_TOKEN_AUDIENCE, API_TOKEN_ISSUER, API_VERIFIER_CLOCK_TOLERANCE_SEC, ApiAccessClaimsSchema, type ApiAccessClaims,
} from "@matrix-os/contracts/public-api";

type ApiJwtKey = { publicKey: KeyObject } | { secret: string };
let cachedPublicKey: { encoded: string; key: ApiJwtKey | null } | undefined;

export function readApiJwtKeyConfig(env: NodeJS.ProcessEnv = process.env, hostKey?: string | null): ApiJwtKey | null {
  if (hostKey === null) return null;
  const encoded = (hostKey ?? env.MATRIX_API_PUBLIC_KEY)?.trim();
  if (encoded) {
    if (cachedPublicKey?.encoded === encoded) return cachedPublicKey.key;
    try {
      const publicKey = encoded.startsWith("-----BEGIN PUBLIC KEY-----")
        ? createPublicKey(encoded)
        : createPublicKey({ key: Buffer.from(encoded, "base64"), type: "spki", format: "der" });
      const bits = publicKey.asymmetricKeyDetails?.modulusLength ?? 0;
      if (publicKey.asymmetricKeyType !== "rsa" || bits < 2048 || bits > 4096) throw new Error("Invalid API verification key");
      const key = { publicKey };
      cachedPublicKey = { encoded, key };
      return key;
    } catch (error: unknown) {
      console.warn("[public-api] API verification key unavailable", error instanceof Error ? error.name : "UnknownError");
      cachedPublicKey = { encoded, key: null };
      return null;
    }
  }
  const local = env.NODE_ENV === "test" || env.NODE_ENV === "development"
    || (env.NODE_ENV !== "production" && env.MATRIX_AUTH_ALLOW_INSECURE_DEV === "1");
  const secret = env.PLATFORM_JWT_SECRET;
  return local && !env.MATRIX_MACHINE_ID && secret && secret.length >= 32 ? { secret } : null;
}

/** A routing hint only. The caller still verifies the JWT before using any claims. */
export function isApiAccessTokenCandidate(bearer: string): boolean {
  if (bearer.length > API_ACCESS_MAX_JWT_LENGTH) return false;
  try {
    const { aud } = decodeJwt(bearer);
    return aud === API_TOKEN_AUDIENCE || (Array.isArray(aud) && aud.includes(API_TOKEN_AUDIENCE));
  } catch (error: unknown) {
    if (error instanceof errors.JWTInvalid) return false;
    throw error;
  }
}

/** Set by auth on `/api/v1/*` or an App OS upgrade after the access JWT verified (spec 2773 K3). */
export const API_TOKEN_CLAIMS_CONTEXT_KEY = "apiTokenClaims";

/** Token ids revoked on the platform, pushed to this gateway (A4); capped and expiring. */
const MAX_REVOKED = 10_000;
/** Longer than an access JWT's life (300 s) plus the 30 s clock tolerance, so a revoked JWT never comes back. */
const REVOKED_TTL_MS = 7 * 60_000;
const revoked = new Map<string, number>();
export function markApiTokenRevoked(tokenId: string, now = Date.now()): void {
  revoked.delete(tokenId);
  revoked.set(tokenId, now + REVOKED_TTL_MS);
  while (revoked.size > MAX_REVOKED) revoked.delete(revoked.keys().next().value!);
}
export function isApiTokenRevoked(tokenId: string, now = Date.now()): boolean {
  const until = revoked.get(tokenId);
  if (until === undefined) return false;
  if (until <= now) { revoked.delete(tokenId); return false; }
  return true;
}

/**
 * Verifies a `matrix-os-api` access JWT. Returns null for anything else, so the
 * caller falls back to ordinary auth, which refuses this audience everywhere.
 */
export async function verifyApiAccessJwt(token: string, key: ApiJwtKey): Promise<ApiAccessClaims | null> {
  try {
    const asymmetric = "publicKey" in key;
    if (!asymmetric && key.secret.length < 32) return null;
    const material = asymmetric ? key.publicKey : new TextEncoder().encode(key.secret);
    const { payload } = await jwtVerify(token, material, {
      issuer: API_TOKEN_ISSUER, audience: API_TOKEN_AUDIENCE,
      algorithms: asymmetric ? ["RS256"] : ["HS256"], clockTolerance: API_VERIFIER_CLOCK_TOLERANCE_SEC, requiredClaims: ["exp"],
    });
    const claims = ApiAccessClaimsSchema.safeParse(payload);
    if (!claims.success || isApiTokenRevoked(claims.data.tid)) return null;
    return claims.data;
  } catch (error: unknown) {
    if (error instanceof Error && /^ERR_J(WT|WS|OSE)/.test((error as Error & { code?: string }).code ?? "")) return null;
    console.warn("[public-api] access token check failed", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}
