import { TODOIST_CONNECT_CALLBACK_PATH } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { GoogleWorkspaceOAuthError, type WorkspaceCredentials } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";

const issuer = "https://app.todoist.com";
export const TODOIST_API_ORIGIN = "https://api.todoist.com";
export const TODOIST_READ_SCOPE = "data:read";
export const TODOIST_WRITE_SCOPE = "data:read_write";
const tokenUrl = TODOIST_API_ORIGIN + "/oauth/access_token";
const accountUrl = TODOIST_API_ORIGIN + "/api/v1/user";
const revokeUrl = TODOIST_API_ORIGIN + "/api/v1/revoke";
const responseCap = 64 * 1024;
const tokenString = z.string().min(1).max(16_384).regex(/^[!-~]+$/);
const accountId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const tokenReply = z.object({
  access_token: tokenString,
  refresh_token: tokenString.optional(),
  expires_in: z.number().int().min(1).max(604_800),
  scope: z.string().max(4096).optional(),
  token_type: z.string().regex(/^bearer$/i),
});
const accountReply = z.object({
  id: accountId,
  email: z.email().max(254).nullish(),
  full_name: z.string().trim().min(1).max(100).nullish(),
});
const errorReply = z.object({ error: z.string().max(64) });

function requestSignal(caller?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(10_000);
  return caller ? AbortSignal.any([caller, timeout]) : timeout;
}

export function createTodoistConnectOAuth(options: {
  clientId: string; clientSecret: string; redirectUri: string; fetcher?: typeof fetch; now?: () => number;
}) {
  const { clientId, clientSecret, redirectUri, fetcher = fetch, now = Date.now } = options;
  const callback = new URL(redirectUri);
  if (!/^[A-Za-z0-9._-]{1,512}$/.test(clientId) || !tokenString.max(4096).safeParse(clientSecret).success
    || callback.protocol !== "https:" || callback.pathname !== TODOIST_CONNECT_CALLBACK_PATH
    || callback.username || callback.password || callback.hash || callback.search) throw new GoogleWorkspaceOAuthError();

  async function exchangeToken(params: Record<string, string>, signal: AbortSignal, priorScopes?: readonly string[]) {
    const response = await withinIntegrationDeadline(() => fetcher(tokenUrl, {
      method: "POST",
      redirect: "error",
      signal,
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ ...params, client_id: clientId, client_secret: clientSecret }),
    }), signal);
    if (!response.ok) {
      if (response.status === 400 || response.status === 401 || response.status === 403) {
        const error = errorReply.safeParse(await readGoogleWorkspaceJson(response, 8192, signal));
        if (error.success && error.data.error === "invalid_grant") throw new GoogleWorkspaceOAuthError("invalid_grant");
      } else {
        discardGoogleWorkspaceBody(response.body);
      }
      throw new GoogleWorkspaceOAuthError();
    }
    const token = tokenReply.safeParse(await readGoogleWorkspaceJson(response, responseCap, signal));
    // Todoist may return 200 without a replacement refresh token after consuming the old token.
    if (!token.success || !token.data.refresh_token) {
      throw new GoogleWorkspaceOAuthError(priorScopes ? "invalid_grant" : "consent_required");
    }
    const rawScopes = token.data.scope?.trim().split(/[\s,]+/) ?? priorScopes ?? [];
    const scope = rawScopes.includes(TODOIST_WRITE_SCOPE) ? TODOIST_WRITE_SCOPE
      : rawScopes.includes(TODOIST_READ_SCOPE) ? TODOIST_READ_SCOPE : undefined;
    if (!scope || (scope === TODOIST_WRITE_SCOPE && priorScopes && !priorScopes.includes(TODOIST_WRITE_SCOPE))) {
      throw new GoogleWorkspaceOAuthError(priorScopes ? "invalid_grant" : "consent_required");
    }
    return {
      clientId,
      accessToken: token.data.access_token,
      refreshToken: token.data.refresh_token,
      expiresAt: now() + token.data.expires_in * 1000,
      scopes: [scope],
    };
  }

  async function readAccount(accessToken: string, signal: AbortSignal) {
    const response = await withinIntegrationDeadline(() => fetcher(accountUrl, {
      method: "GET", redirect: "error", signal, headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
    }), signal);
    if (!response.ok) {
      discardGoogleWorkspaceBody(response.body);
      throw new GoogleWorkspaceOAuthError("consent_required");
    }
    const account = accountReply.safeParse(await readGoogleWorkspaceJson(response, responseCap, signal));
    if (!account.success) throw new GoogleWorkspaceOAuthError("consent_required");
    return account.data;
  }

  return {
    authorize(state: string) {
      const url = new URL("/oauth/authorize", issuer);
      url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, state,
        response_type: "code", scope: TODOIST_WRITE_SCOPE }).toString();
      return url.href;
    },
    async exchange(code: string, _verifier: string, caller?: AbortSignal) {
      const signal = requestSignal(caller);
      const credentials = await exchangeToken({ grant_type: "authorization_code", code, redirect_uri: redirectUri }, signal);
      const { id: subject, email, full_name: displayName } = await readAccount(credentials.accessToken, signal);
      return { subject, email: email?.toLowerCase() ?? null, displayName: displayName ?? undefined, credentials: { ...credentials, subject } };
    },
    async refresh(previous: WorkspaceCredentials, caller?: AbortSignal) {
      if (!("refreshToken" in previous) || previous.clientId !== clientId || !accountId.safeParse(previous.subject).success) {
        throw new GoogleWorkspaceOAuthError("consent_required");
      }
      const signal = requestSignal(caller);
      const next = await exchangeToken({ grant_type: "refresh_token", refresh_token: previous.refreshToken }, signal, previous.scopes);
      let subject: string;
      try {
        subject = (await readAccount(next.accessToken, signal)).id;
      } catch (error: unknown) {
        // The provider already consumed the stored token. Require reconnection if identity cannot be verified.
        console.warn("[todoist-connect] Rotated token identity unavailable", error instanceof Error ? error.name : "UnknownError");
        throw new GoogleWorkspaceOAuthError("invalid_grant");
      }
      if (subject !== previous.subject) throw new GoogleWorkspaceOAuthError("invalid_grant");
      return { ...next, subject };
    },
    async revoke(credential: WorkspaceCredentials, caller?: AbortSignal) {
      if (credential.clientId !== clientId) throw new GoogleWorkspaceOAuthError("consent_required");
      const signal = requestSignal(caller);
      const authorization = "Basic " + Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
      const response = await withinIntegrationDeadline(() => fetcher(revokeUrl, {
        method: "POST", redirect: "error", signal,
        headers: { Authorization: authorization, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: credential.accessToken, token_type_hint: "access_token" }),
      }), signal);
      discardGoogleWorkspaceBody(response.body);
      if (!response.ok) throw new GoogleWorkspaceOAuthError();
    },
  };
}
