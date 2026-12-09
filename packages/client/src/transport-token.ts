import { ApiTokenExchangeResponseSchema } from "@matrix-os/contracts/public-api";
import { MatrixClientError } from "./errors.js";

/**
 * Bearer source for outside agents (spec 2773 S2): exchanges an `mtx_` token
 * for 5-minute access JWTs at the platform and refreshes at 80% of their
 * life. The secret is only ever sent in a request body.
 */
export const EXCHANGE_TIMEOUT_MS = 5_000;

export function createTokenAuth(options: {
  platformUrl: string;
  /** The `mtx_` secret, from MATRIX_TOKEN; never from argv. */
  token: string;
  fetch?: typeof fetch;
  now?: () => number;
}): (() => Promise<string>) & { grantedScopes(): string[] | null } {
  const fetcher: typeof fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const now = options.now ?? Date.now;
  let current: { accessToken: string; refreshAt: number; expiresAt: number; scopes: string[] } | null = null;
  let inFlight: Promise<string> | null = null;

  async function exchange(): Promise<string> {
    let response: Response;
    try {
      response = await fetcher(`${options.platformUrl.replace(/\/+$/, "")}/api/tokens/exchange`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: options.token }),
        signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS), redirect: "error",
      });
    } catch (error: unknown) {
      // The platform is unreachable: keep using a still-valid JWT (spec 2773 failure modes).
      if (current && current.expiresAt > now()) return current.accessToken;
      throw new MatrixClientError(error instanceof Error && error.name === "TimeoutError" ? "timeout" : "offline");
    }
    if (response.status === 401) throw new MatrixClientError("unauthorized");
    if (response.status === 429) throw new MatrixClientError("busy");
    if (!response.ok) {
      if (current && current.expiresAt > now()) return current.accessToken;
      throw new MatrixClientError("unavailable");
    }
    const body: unknown = await response.json().catch((error: unknown) => {
      if (!(error instanceof SyntaxError)) console.warn("[matrix-client] exchange reply unreadable", error instanceof Error ? error.name : "UnknownError");
      return null;
    });
    const parsed = ApiTokenExchangeResponseSchema.safeParse(body);
    if (!parsed.success) throw new MatrixClientError("unavailable");
    const issuedAt = now();
    const life = Math.max(0, parsed.data.expiresAt - issuedAt);
    current = { accessToken: parsed.data.accessToken, expiresAt: parsed.data.expiresAt, refreshAt: issuedAt + life * 0.8, scopes: parsed.data.scopes };
    return current.accessToken;
  }

  const auth = () => {
    if (current && now() < current.refreshAt) return Promise.resolve(current.accessToken);
    inFlight ??= exchange().finally(() => { inFlight = null; });
    return inFlight;
  };
  /** The scopes of the last access JWT, so tools can be listed by scope; null before the first exchange. */
  return Object.assign(auth, { grantedScopes: () => current?.scopes ?? null });
}
