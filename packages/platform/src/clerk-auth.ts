export interface ClerkTokenPayload {
  sub: string;
  sid?: unknown;
  [key: string]: unknown;
}

export interface VerifyResult {
  authenticated: boolean;
  userId?: string;
  sessionId?: string;
  /** Verified Clerk JWT epoch seconds, when exposed by the verifier. */
  tokenExpiresAt?: number;
  issuer?: string;
  expiresAt?: number;
  /**
   * Minutes since the session's most recent factor verification, from the
   * Clerk session token `fva` claim (first and second factor ages; -1 means
   * never). Absent when the token has no usable claim. Spec 2731 step-up.
   */
  factorVerificationAgeMinutes?: number;
  error?: string;
}

/** The freshest verified factor age from Clerk's `fva` claim, or undefined. */
export function factorVerificationAgeMinutes(fva: unknown): number | undefined {
  if (!Array.isArray(fva) || fva.length === 0 || fva.length > 2) return undefined;
  const ages = fva.filter((age): age is number => typeof age === 'number' && Number.isSafeInteger(age) && age >= 0);
  return ages.length > 0 ? Math.min(...ages) : undefined;
}

/** Positive human-session evidence only; ordinary user routing stays unchanged. */
export function hasVerifiedClerkBrowserSession(result: VerifyResult, expectedUserId: string, now = Math.floor(Date.now() / 1000)):
  result is VerifyResult & { sessionId: string; tokenExpiresAt: number } {
  return expectedUserId.trim().length > 0 && result.authenticated && result.userId === expectedUserId && typeof result.sessionId === "string"
    && result.sessionId.trim().length > 0 && result.tokenExpiresAt !== undefined && Number.isSafeInteger(result.tokenExpiresAt)
    && result.tokenExpiresAt > 0 && result.tokenExpiresAt > now;
}

export const CLERK_SESSION_REVOKE_TIMEOUT_MS = 10_000;

export interface ClerkAuthDeps {
  verifyToken: (token: string) => Promise<ClerkTokenPayload>;
  revokeSession?: (sessionId: string) => Promise<void>;
}

export type ClerkVerificationConfig = {
  verifyTokenOptions: { secretKey: string } | { jwtKey: string };
  sessionRevocationSecret: string | undefined;
};

export function resolveClerkVerificationConfig(
  env: NodeJS.ProcessEnv,
): ClerkVerificationConfig | null {
  // Preserve the existing production input, including malformed values. Local
  // JWT-key support must not change verification or revocation credentials.
  const secretKey = env.CLERK_SECRET_KEY;
  if (secretKey) {
    return {
      verifyTokenOptions: { secretKey },
      sessionRevocationSecret: secretKey,
    };
  }

  const jwtKey = env.CLERK_JWT_KEY?.trim();
  return jwtKey
    ? {
        verifyTokenOptions: { jwtKey },
        sessionRevocationSecret: undefined,
      }
    : null;
}

export interface ClerkAuth {
  extractToken(
    authHeader: string | undefined,
    cookieHeader: string | undefined,
  ): string | null;
  verify(token: string): Promise<VerifyResult>;
  verifyAndMatchOwner(
    token: string,
    expectedUserId: string,
  ): Promise<VerifyResult>;
  revokeSession(sessionId: string): Promise<boolean>;
  isPublicPath(path: string): boolean;
}

const PUBLIC_PATHS = ["/health"];

export function createClerkSessionRevoker(opts: {
  secretKey: string;
  apiUrl?: string;
  fetchImpl?: typeof fetch;
}): (sessionId: string) => Promise<void> {
  const apiUrl = opts.apiUrl ?? "https://api.clerk.com";
  const fetchImpl = opts.fetchImpl ?? fetch;
  return async (sessionId) => {
    const response = await fetchImpl(
      `${apiUrl}/v1/sessions/${encodeURIComponent(sessionId)}/revoke`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${opts.secretKey}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(CLERK_SESSION_REVOKE_TIMEOUT_MS),
      },
    );
    if (!response.ok) {
      throw new Error("Clerk session revoke failed");
    }
  };
}

function verifiedResultFromPayload(payload: ClerkTokenPayload): VerifyResult {
  return {
    authenticated: true,
    userId: payload.sub,
    ...(typeof payload.exp === "number" && Number.isSafeInteger(payload.exp) && payload.exp > 0 ? { tokenExpiresAt: payload.exp } : {}),
    ...(typeof payload.iss === "string" ? { issuer: payload.iss } : {}),
    ...(typeof payload.exp === "number" && Number.isSafeInteger(payload.exp) ? { expiresAt: payload.exp * 1000 } : {}),
    ...(typeof payload.sid === "string" && payload.sid.length > 0
      ? { sessionId: payload.sid }
      : {}),
    ...(factorVerificationAgeMinutes(payload.fva) !== undefined
      ? { factorVerificationAgeMinutes: factorVerificationAgeMinutes(payload.fva) }
      : {}),
  };
}

export function createClerkAuth(deps: ClerkAuthDeps): ClerkAuth {
  return {
    extractToken(authHeader, cookieHeader) {
      if (authHeader?.startsWith("Bearer ")) {
        return authHeader.slice(7);
      }

      if (cookieHeader) {
        const match = cookieHeader.match(
          /(?:^|;\s*)__session=([^\s;]+)/,
        );
        if (match) return match[1];
      }

      return null;
    },

    async verify(token) {
      try {
        const payload = await deps.verifyToken(token);
        return verifiedResultFromPayload(payload);
      } catch (err) {
        return {
          authenticated: false,
          error: err instanceof Error ? err.message : "Token verification failed",
        };
      }
    },

    async verifyAndMatchOwner(token, expectedUserId) {
      try {
        const payload = await deps.verifyToken(token);
        if (payload.sub !== expectedUserId) {
          return { authenticated: false, error: "User mismatch" };
        }
        return verifiedResultFromPayload(payload);
      } catch (err) {
        return {
          authenticated: false,
          error: err instanceof Error ? err.message : "Token verification failed",
        };
      }
    },

    async revokeSession(sessionId) {
      if (!deps.revokeSession) return false;
      await deps.revokeSession(sessionId);
      return true;
    },

    isPublicPath(path) {
      return PUBLIC_PATHS.includes(path);
    },
  };
}
