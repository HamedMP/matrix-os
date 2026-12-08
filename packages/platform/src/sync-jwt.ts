import { SignJWT, jwtVerify, type JWTPayload } from 'jose';

export const SYNC_JWT_ISSUER = 'matrix-os-platform';
export const SYNC_JWT_AUDIENCE = 'matrix-os-sync';
const DEFAULT_EXPIRES_IN_SEC = 24 * 60 * 60; // 24 hours

/** Established only at a verified Clerk browser exchange or approved device flow. */
export type UserSessionProvenance = 'clerk-device' | 'clerk-browser';
export function isUserSessionProvenance(value: unknown): value is UserSessionProvenance {
  return value === 'clerk-device' || value === 'clerk-browser';
}

export type TrustedNativeDeviceClient = 'matrix-os-desktop' | 'matrix-os-macos';
export function isTrustedNativeDeviceClient(value: unknown): value is TrustedNativeDeviceClient {
  return value === 'matrix-os-desktop' || value === 'matrix-os-macos';
}

export interface SyncJwtClaims extends JWTPayload {
  sub: string; // clerkUserId
  handle: string;
  gateway_url: string;
  runtime_slot?: string;
  session_provenance?: UserSessionProvenance;
  /** Server-issued positive human provenance, never inferred from an older label. */
  verified_human_browser?: true;
  client?: TrustedNativeDeviceClient;
  verified_human_device?: true;
  aud?: string | string[];
  iat: number;
  exp: number;
  iss: string;
}

export interface IssueOpts {
  secret: string;
  clerkUserId: string;
  handle: string;
  gatewayUrl: string;
  runtimeSlot?: string;
  sessionProvenance?: UserSessionProvenance;
  verifiedHumanBrowser?: true;
  client?: TrustedNativeDeviceClient;
  verified_human_device?: true;
  expiresInSec?: number;
  now?: number; // epoch seconds; defaults to current time
}

export interface IssuedJwt {
  token: string;
  expiresAt: number; // epoch ms
  claims: SyncJwtClaims;
}

export interface VerifyOpts {
  secret?: string; // HS256
  publicKey?: CryptoKey | Uint8Array; // RS256 (future use)
  expectedHandle?: string;
  clockTolerance?: number; // seconds
  now?: number; // epoch seconds; for testing
}

function secretToKey(secret: string): Uint8Array {
  if (secret.length < 32) {
    throw new Error(
      'PLATFORM_JWT_SECRET must be at least 32 characters (HS256 minimum key size)',
    );
  }
  return new TextEncoder().encode(secret);
}

export async function issueSyncJwt(opts: IssueOpts): Promise<IssuedJwt> {
  if (opts.sessionProvenance !== undefined && !isUserSessionProvenance(opts.sessionProvenance)) {
    throw new Error('Invalid sync JWT claims');
  }
  if (opts.verifiedHumanBrowser !== undefined && (opts.verifiedHumanBrowser !== true || opts.sessionProvenance !== 'clerk-browser')) {
    throw new Error('Invalid sync JWT claims');
  }
  if ((opts.client !== undefined || opts.verified_human_device !== undefined)
    && (!isTrustedNativeDeviceClient(opts.client) || opts.verified_human_device !== true
      || opts.sessionProvenance !== 'clerk-device')) {
    throw new Error('Invalid sync JWT claims');
  }
  const key = secretToKey(opts.secret);
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  const expiresInSec = opts.expiresInSec ?? DEFAULT_EXPIRES_IN_SEC;
  const exp = now + expiresInSec;
  if ((opts.verifiedHumanBrowser === true || opts.verified_human_device === true)
    && (!Number.isSafeInteger(exp) || exp <= 0 || exp <= now)) {
    throw new Error('Invalid sync JWT claims');
  }

  const claims: SyncJwtClaims = {
    sub: opts.clerkUserId,
    handle: opts.handle,
    gateway_url: opts.gatewayUrl,
    ...(opts.runtimeSlot ? { runtime_slot: opts.runtimeSlot } : {}),
    ...(opts.sessionProvenance ? { session_provenance: opts.sessionProvenance } : {}),
    ...(opts.verifiedHumanBrowser === true ? { verified_human_browser: true as const } : {}),
    ...(opts.verified_human_device === true ? { client: opts.client, verified_human_device: true as const } : {}),
    aud: SYNC_JWT_AUDIENCE,
    iat: now,
    exp,
    iss: SYNC_JWT_ISSUER,
  };

  const token = await new SignJWT(claims)
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setAudience(SYNC_JWT_AUDIENCE)
    .sign(key);

  return { token, expiresAt: exp * 1000, claims };
}

export function isSyncJwtConfigError(err: unknown): boolean {
  return err instanceof Error && (
    err.message === 'verifySyncJwt requires either secret or publicKey' ||
    err.message.includes('PLATFORM_JWT_SECRET must be at least 32 characters')
  );
}

export async function verifySyncJwt(
  token: string,
  opts: VerifyOpts,
): Promise<SyncJwtClaims> {
  if (!opts.secret && !opts.publicKey) {
    throw new Error('verifySyncJwt requires either secret or publicKey');
  }

  const key = opts.secret ? secretToKey(opts.secret) : opts.publicKey!;

  const { payload } = await jwtVerify(token, key, {
    issuer: SYNC_JWT_ISSUER,
    audience: SYNC_JWT_AUDIENCE,
    algorithms: opts.publicKey ? ['RS256'] : ['HS256'],
    clockTolerance: opts.clockTolerance ?? 30,
    currentDate: opts.now !== undefined ? new Date(opts.now * 1000) : undefined,
  });

  if (
    typeof payload.sub !== 'string' ||
    payload.sub.length === 0 ||
    typeof payload.handle !== 'string' ||
    payload.handle.length === 0 ||
    typeof payload.gateway_url !== 'string' ||
    (payload.runtime_slot !== undefined && typeof payload.runtime_slot !== 'string') ||
    (payload.session_provenance !== undefined && !isUserSessionProvenance(payload.session_provenance)) ||
    (payload.verified_human_browser !== undefined && (payload.verified_human_browser !== true || payload.session_provenance !== 'clerk-browser'
      || !Number.isSafeInteger(payload.exp) || (payload.exp as number) <= 0)) ||
    typeof payload.iat !== 'number' ||
    typeof payload.exp !== 'number'
  ) {
    throw new Error('Invalid sync JWT claims');
  }

  if (opts.expectedHandle && payload.handle !== opts.expectedHandle) {
    throw new Error(
      `JWT handle "${payload.handle}" does not match expected "${opts.expectedHandle}"`,
    );
  }

  if (!isTrustedNativeDeviceClient(payload.client)) delete payload.client;
  if (payload.verified_human_device !== true || payload.client === undefined
    || payload.session_provenance !== 'clerk-device' || !Number.isSafeInteger(payload.exp) || payload.exp <= 0) {
    delete payload.verified_human_device;
  }

  return payload as SyncJwtClaims;
}
