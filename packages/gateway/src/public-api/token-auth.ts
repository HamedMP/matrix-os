import { jwtVerify } from "jose";
import {
  API_TOKEN_AUDIENCE, API_TOKEN_ISSUER, API_VERIFIER_CLOCK_TOLERANCE_SEC, ApiAccessClaimsSchema, type ApiAccessClaims,
} from "@matrix-os/contracts/public-api";
import type { JwtKeyConfig } from "../auth-jwt.js";

/** Set by the auth middleware on `/api/v1/*` only, after the access JWT verified (spec 2773 K3). */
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
export async function verifyApiAccessJwt(token: string, key: JwtKeyConfig): Promise<ApiAccessClaims | null> {
  try {
    const material = key.secret ? new TextEncoder().encode(key.secret) : key.publicKey;
    if (!material || (key.secret && key.secret.length < 32)) return null;
    const { payload } = await jwtVerify(token, material, {
      issuer: API_TOKEN_ISSUER, audience: API_TOKEN_AUDIENCE,
      algorithms: key.publicKey ? ["RS256"] : ["HS256"], clockTolerance: API_VERIFIER_CLOCK_TOLERANCE_SEC,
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
