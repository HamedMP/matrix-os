import type { SyncJwtClaims } from "./auth-jwt.js";

export const JWT_CLAIMS_CONTEXT_KEY = "jwtClaims";
export const PLATFORM_USER_ID_CONTEXT_KEY = "platformUserId";
export const AUTH_CONTEXT_READY_CONTEXT_KEY = "authContextReady";
export const VERIFIED_RUNTIME_BEARER_CONTEXT_KEY = "verifiedRuntimeBearer";
export const DELEGATED_RUN_PRINCIPAL_CONTEXT_KEY = "delegatedRunPrincipal";
export const SAFE_PRINCIPAL_USER_ID = /^[A-Za-z0-9_-]{1,256}$/;

export type PrincipalSource = "jwt" | "platform-verified" | "configured-container" | "dev-default";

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

export const LOCAL_TERMINAL_AGENT_CONTEXT_KEY = "localTerminalAgent";

/** The caller is a process in one of this computer's own terminals, with the local token (spec 2692). */
export function markLocalTerminalAgent(c: PrincipalContextWriter): void {
  if (typeof c.set === "function") c.set(LOCAL_TERMINAL_AGENT_CONTEXT_KEY as never, true);
}

export function isLocalTerminalAgent(c: PrincipalContextReader): boolean {
  return typeof c.get === "function" && c.get(LOCAL_TERMINAL_AGENT_CONTEXT_KEY as never) === true;
}

export function hasVerifiedRuntimeBearer(c: PrincipalContextReader): boolean {
  return typeof c.get === "function" && c.get(VERIFIED_RUNTIME_BEARER_CONTEXT_KEY as never) === true;
}

/** Only the authentication middleware may set this, for run-scoped agent bearers
 * (Matrix MCP, Hermes) that project an owner principal without an owner session. */
export function markDelegatedRunPrincipal(c: PrincipalContextWriter): void {
  if (typeof c.set === "function") c.set(DELEGATED_RUN_PRINCIPAL_CONTEXT_KEY as never, true);
}

/** An owner session (platform-issued JWT or platform-verified browser proxy),
 * never a configured-owner/dev fallback or an agent run bearer. */
export function isInteractiveOwnerPrincipal(c: PrincipalContextReader, principal: RequestPrincipal | null): boolean {
  return Boolean(principal && (principal.source === "jwt" || principal.source === "platform-verified")
    && !(typeof c.get === "function" && c.get(DELEGATED_RUN_PRINCIPAL_CONTEXT_KEY as never) === true));
}

export function isAuthContextReady(c: PrincipalContextReader): boolean {
  return typeof c.get === "function" && c.get(AUTH_CONTEXT_READY_CONTEXT_KEY as never) === true;
}

function readClaims(c: PrincipalContextReader): SyncJwtClaims | undefined {
  if (typeof c.get !== "function") return undefined;
  return c.get(JWT_CLAIMS_CONTEXT_KEY as never) as SyncJwtClaims | undefined;
}

/** JWT expiry is available only after the runtime bearer was authenticated. */
export function readVerifiedRuntimeJwtExpiry(c: PrincipalContextReader): number | undefined {
  if (!hasVerifiedRuntimeBearer(c)) return undefined;
  const exp = readClaims(c)?.exp;
  return typeof exp === "number" && Number.isSafeInteger(exp * 1000) ? exp * 1000 : undefined;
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

  if (runtime.configuredUserId && runtime.isTrustedSingleUserGateway) {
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
