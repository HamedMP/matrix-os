import type { SyncJwtClaims } from "./auth-jwt.js";
import { LocalComputerOwnerIdSchema } from "@matrix-os/contracts";

export const JWT_CLAIMS_CONTEXT_KEY = "jwtClaims";
export const PLATFORM_USER_ID_CONTEXT_KEY = "platformUserId";
export const AUTH_CONTEXT_READY_CONTEXT_KEY = "authContextReady";
export const VERIFIED_RUNTIME_BEARER_CONTEXT_KEY = "verifiedRuntimeBearer";
export const DELEGATED_RUN_PRINCIPAL_CONTEXT_KEY = "delegatedRunPrincipal";
export const SAFE_PRINCIPAL_USER_ID = /^[A-Za-z0-9_-]{1,256}$/;
const VERIFIED_HUMAN_DEVICE_CONTEXT_KEY = "verifiedHumanDevice";

/** `api-token` is set only by the public API's token path (spec 2773 K3); no other route accepts it. */
export type PrincipalSource = "jwt" | "platform-verified" | "configured-container" | "dev-default" | "api-token" | "local-owner";

export interface RequestPrincipal {
  userId: string;
  source: PrincipalSource;
}

export interface PrincipalRuntimeConfig {
  configuredUserId?: string;
  isTrustedSingleUserGateway: boolean;
  authEnabled: boolean;
  isProduction: boolean;
  isLocalDevelopment: boolean;
  devDefaultUserId: string;
  requireAuthContextReady?: boolean;
}

type PrincipalContextReader = { get: (key: never) => unknown };
type PrincipalContextWriter = { set: (key: never, value: unknown) => unknown };
// Entries live only as long as their authenticated Hono request context.
const verifiedLocalOwners = new WeakMap<PrincipalContextReader, string>();

export class MissingRequestPrincipalError extends Error {
  constructor() {
    super("Missing request principal");
    this.name = "MissingRequestPrincipalError";
  }
}

export class InvalidRequestPrincipalError extends Error {
  constructor(readonly source: PrincipalSource) {
    super("Invalid request principal");
    this.name = "InvalidRequestPrincipalError";
  }
}

export class RequestPrincipalMisconfiguredError extends Error {
  constructor() {
    super("Request principal context is not initialized");
    this.name = "RequestPrincipalMisconfiguredError";
  }
}

export type RequestPrincipalError =
  | MissingRequestPrincipalError
  | InvalidRequestPrincipalError
  | RequestPrincipalMisconfiguredError;

export function markAuthContextReady(c: PrincipalContextWriter): void {
  if (typeof c.set === "function") {
    c.set(AUTH_CONTEXT_READY_CONTEXT_KEY as never, true);
  }
}

/** Only the authentication middleware may set this after actual header verification.
 * Configured-owner and insecure-development identity alone are not bearer proof. */
export function markVerifiedRuntimeBearer(c: PrincipalContextWriter): void {
  if (typeof c.set === "function") c.set(VERIFIED_RUNTIME_BEARER_CONTEXT_KEY as never, true);
}

export function hasVerifiedRuntimeBearer(c: PrincipalContextReader): boolean {
  return typeof c.get === "function" && c.get(VERIFIED_RUNTIME_BEARER_CONTEXT_KEY as never) === true;
}

/** Set by authMiddleware after verifying the platform's device proof for the authenticated user. */
export function markVerifiedHumanDevice(c: PrincipalContextWriter): void {
  c.set(VERIFIED_HUMAN_DEVICE_CONTEXT_KEY as never, true);
}

export function hasVerifiedHumanDevice(c: PrincipalContextReader): boolean {
  return typeof c.get === "function" && c.get(VERIFIED_HUMAN_DEVICE_CONTEXT_KEY as never) === true;
}

/** Only the authentication middleware may set this, for run-scoped agent bearers
 * (Matrix MCP, Hermes) that project an owner principal without an owner session. */
export function markDelegatedRunPrincipal(c: PrincipalContextWriter): void {
  if (typeof c.set === "function") c.set(DELEGATED_RUN_PRINCIPAL_CONTEXT_KEY as never, true);
}

/** Only local-profile authentication calls this, after verifying bearer and private connection. */
export function markVerifiedLocalOwner(
  c: PrincipalContextReader & PrincipalContextWriter,
  ownerId: string,
): void {
  if (!LocalComputerOwnerIdSchema.safeParse(ownerId).success || readClaims(c) || readPlatformUserId(c)
    || c.get(DELEGATED_RUN_PRINCIPAL_CONTEXT_KEY as never) === true) {
    throw new InvalidRequestPrincipalError("local-owner");
  }
  verifiedLocalOwners.set(c, ownerId);
  markAuthContextReady(c);
}

/** Platform owner sessions are the default. Local actions must explicitly accept supervisor authority. */
export function isInteractiveOwnerPrincipal(
  c: PrincipalContextReader,
  principal: RequestPrincipal | null,
  options?: { allowLocalOwner: boolean },
): boolean {
  if (!principal || typeof c.get === "function" && c.get(DELEGATED_RUN_PRINCIPAL_CONTEXT_KEY as never) === true) return false;
  if (principal.source === "local-owner") {
    return options?.allowLocalOwner === true && verifiedLocalOwners.get(c) === principal.userId
      && !readClaims(c) && !readPlatformUserId(c);
  }
  return principal.source === "jwt" || principal.source === "platform-verified";
}

export function isAuthContextReady(c: PrincipalContextReader): boolean {
  return typeof c.get === "function" && c.get(AUTH_CONTEXT_READY_CONTEXT_KEY as never) === true;
}

function readClaims(c: PrincipalContextReader): SyncJwtClaims | undefined {
  if (typeof c.get !== "function") return undefined;
  return c.get(JWT_CLAIMS_CONTEXT_KEY as never) as SyncJwtClaims | undefined;
}

function readPlatformUserId(c: PrincipalContextReader): string | undefined {
  if (typeof c.get !== "function") return undefined;
  return c.get(PLATFORM_USER_ID_CONTEXT_KEY as never) as string | undefined;
}

function isLocalDevelopmentEnv(env: NodeJS.ProcessEnv): boolean {
  const nodeEnv = env.NODE_ENV;
  return nodeEnv === undefined || nodeEnv === "" || nodeEnv === "development" || nodeEnv === "test" || nodeEnv === "local";
}

export function readPrincipalRuntimeConfig(env: NodeJS.ProcessEnv = process.env): PrincipalRuntimeConfig {
  const configuredUserId = env.MATRIX_USER_ID;
  return {
    authEnabled: Boolean(env.MATRIX_AUTH_TOKEN),
    configuredUserId,
    devDefaultUserId: "default",
    isLocalDevelopment: isLocalDevelopmentEnv(env),
    isProduction: env.NODE_ENV === "production",
    isTrustedSingleUserGateway: Boolean(configuredUserId),
  };
}

function assertSafePrincipalUserId(userId: string, source: PrincipalSource): void {
  if (!SAFE_PRINCIPAL_USER_ID.test(userId)) {
    throw new InvalidRequestPrincipalError(source);
  }
}

export function setPlatformVerifiedPrincipal(c: PrincipalContextWriter, userId: string): void {
  assertSafePrincipalUserId(userId, "platform-verified");
  c.set(PLATFORM_USER_ID_CONTEXT_KEY as never, userId);
}

export function getOptionalRequestPrincipal(
  c: PrincipalContextReader,
  config: Partial<PrincipalRuntimeConfig> = {},
): RequestPrincipal | null {
  const runtime = { ...readPrincipalRuntimeConfig(), ...config };
  if (runtime.requireAuthContextReady !== false && !isAuthContextReady(c)) {
    throw new RequestPrincipalMisconfiguredError();
  }

  const localOwnerId = verifiedLocalOwners.get(c);
  if (localOwnerId) {
    if (readClaims(c) || readPlatformUserId(c) || c.get(DELEGATED_RUN_PRINCIPAL_CONTEXT_KEY as never) === true) {
      throw new InvalidRequestPrincipalError("local-owner");
    }
    return { userId: localOwnerId, source: "local-owner" };
  }

  const claims = readClaims(c);
  if (claims) {
    if (typeof claims.sub !== "string" || claims.sub.length === 0) {
      throw new InvalidRequestPrincipalError("jwt");
    }
    assertSafePrincipalUserId(claims.sub, "jwt");
    return { userId: claims.sub, source: "jwt" };
  }

  const platformUserId = readPlatformUserId(c);
  if (platformUserId) {
    assertSafePrincipalUserId(platformUserId, "platform-verified");
    return { userId: platformUserId, source: "platform-verified" };
  }

  if (runtime.configuredUserId && runtime.isTrustedSingleUserGateway && !runtime.configuredUserId.startsWith("local-")) {
    assertSafePrincipalUserId(runtime.configuredUserId, "configured-container");
    return { userId: runtime.configuredUserId, source: "configured-container" };
  }

  const canUseDevDefault =
    runtime.isLocalDevelopment &&
    !runtime.authEnabled &&
    !runtime.isProduction &&
    !runtime.configuredUserId;

  if (canUseDevDefault) {
    assertSafePrincipalUserId(runtime.devDefaultUserId, "dev-default");
    return { userId: runtime.devDefaultUserId, source: "dev-default" };
  }

  return null;
}

export function requireRequestPrincipal(
  c: PrincipalContextReader,
  config: Partial<PrincipalRuntimeConfig> = {},
): RequestPrincipal {
  const principal = getOptionalRequestPrincipal(c, config);
  if (!principal) throw new MissingRequestPrincipalError();
  return principal;
}

export function ownerScopeFromPrincipal(principal: RequestPrincipal): { type: "user"; id: string } {
  return { type: "user", id: principal.userId };
}

export function isRequestPrincipalError(err: unknown): err is RequestPrincipalError {
  return (
    err instanceof MissingRequestPrincipalError ||
    err instanceof InvalidRequestPrincipalError ||
    err instanceof RequestPrincipalMisconfiguredError
  );
}

export function mapRequestPrincipalError(err: RequestPrincipalError, serverErrorMessage = "Request failed"): {
  body: { error: string };
  log: boolean;
  status: 401 | 500;
} {
  if (err instanceof RequestPrincipalMisconfiguredError) {
    return { body: { error: serverErrorMessage }, log: true, status: 500 };
  }
  return { body: { error: "Unauthorized" }, log: false, status: 401 };
}
