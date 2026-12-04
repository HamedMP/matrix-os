import { createHash } from "node:crypto";
import { XERO_CONNECT_CALLBACK_PATH } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { GoogleWorkspaceOAuthError, type WorkspaceCredentials } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";

const issuer = "https://identity.xero.com";
const authorizeEndpoint = "https://login.xero.com/identity/connect/authorize";
const responseCap = 64 * 1024;
const opaqueToken = z.string().min(1).max(16_384).regex(/^[^\s\x00-\x1f\x7f]+$/);
const xeroSubject = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/);
const accountSchema = z.object({ sub: xeroSubject, email: z.email().max(254).nullish(), email_verified: z.boolean().optional() });
const tokenSchema = z.object({ access_token: opaqueToken, refresh_token: opaqueToken,
  expires_in: z.number().int().min(1).max(1800), token_type: z.string().regex(/^bearer$/i), scope: z.string().max(4096).optional() });
const oauthError = z.object({ error: z.string().max(128) });

export const XERO_CONNECT_SCOPES = ["openid", "email", "offline_access", "accounting.invoices.read",
  "accounting.payments.read", "accounting.banktransactions.read", "accounting.contacts"] as const;

export function createXeroConnectOAuth(options: {
  clientId: string; clientSecret: string; redirectUri: string; fetcher?: typeof fetch; now?: () => number;
}) {
  const { clientId, clientSecret, redirectUri, fetcher = fetch, now = Date.now } = options;
  const callback = new URL(redirectUri);
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(clientId) || !opaqueToken.max(4096).safeParse(clientSecret).success
    || callback.protocol !== "https:" || callback.pathname !== XERO_CONNECT_CALLBACK_PATH
    || callback.username || callback.password || callback.hash || callback.search) throw new GoogleWorkspaceOAuthError();
  const authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;
  const deadline = (caller?: AbortSignal) => {
    const timeout = AbortSignal.timeout(10_000);
    return caller ? AbortSignal.any([caller, timeout]) : timeout;
  };
  const post = (path: "/connect/token" | "/connect/revocation", params: Record<string, string>, signal: AbortSignal) =>
    withinIntegrationDeadline(() => fetcher(issuer + path, { method: "POST", redirect: "error", signal,
      headers: { Authorization: authorization, "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams(params),
    }), signal);

  async function exchangeToken(params: Record<string, string>, grantedScopes: readonly string[], signal: AbortSignal) {
    const response = await post("/connect/token", params, signal);
    if (!response.ok) {
      if (response.status === 400) {
        const error = oauthError.safeParse(await readGoogleWorkspaceJson(response, responseCap, signal));
        if (error.success && error.data.error === "invalid_grant") throw new GoogleWorkspaceOAuthError("invalid_grant");
      } else discardGoogleWorkspaceBody(response.body);
      throw new GoogleWorkspaceOAuthError();
    }
    const result = tokenSchema.safeParse(await readGoogleWorkspaceJson(response, responseCap, signal));
    if (!result.success) throw new GoogleWorkspaceOAuthError();
    const token = result.data;
    // OAuth permits the response to omit scope when it is identical to the requested or previously granted scope.
    const scopes = token.scope?.trim().split(/\s+/) ?? grantedScopes;
    if (!XERO_CONNECT_SCOPES.every(scope => scopes.includes(scope))) throw new GoogleWorkspaceOAuthError("consent_required");
    return { clientId, accessToken: token.access_token, refreshToken: token.refresh_token,
      expiresAt: now() + token.expires_in * 1000, scopes: [...XERO_CONNECT_SCOPES] };
  }

  async function getAccount(accessToken: string, signal: AbortSignal) {
    const response = await withinIntegrationDeadline(() => fetcher(issuer + "/connect/userinfo", {
      method: "GET", redirect: "error", signal, headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
    }), signal);
    if (!response.ok) {
      discardGoogleWorkspaceBody(response.body);
      throw new GoogleWorkspaceOAuthError(response.status === 401 ? "invalid_grant" : "unavailable");
    }
    const result = accountSchema.safeParse(await readGoogleWorkspaceJson(response, responseCap, signal));
    if (!result.success) throw new GoogleWorkspaceOAuthError("consent_required");
    return result.data;
  }

  function refreshable(credential: WorkspaceCredentials) {
    if (!("refreshToken" in credential) || credential.clientId !== clientId || !credential.subject
      || !xeroSubject.safeParse(credential.subject).success) throw new GoogleWorkspaceOAuthError("consent_required");
    return { ...credential, subject: credential.subject };
  }

  async function revoke(previous: WorkspaceCredentials, caller?: AbortSignal) {
    const credential = refreshable(previous);
    const signal = deadline(caller);
    const response = await post("/connect/revocation", { token: credential.refreshToken }, signal);
    discardGoogleWorkspaceBody(response.body);
    if (response.status !== 200) throw new GoogleWorkspaceOAuthError();
  }

  return {
    authorize(state: string, verifier: string) {
      const url = new URL(authorizeEndpoint);
      url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: "code", state,
        scope: XERO_CONNECT_SCOPES.join(" "), code_challenge_method: "S256",
        code_challenge: createHash("sha256").update(verifier).digest("base64url") }).toString();
      return url.href;
    },
    async exchange(code: string, verifier: string, caller?: AbortSignal) {
      const signal = deadline(caller);
      const credentials = await exchangeToken({ grant_type: "authorization_code", code, redirect_uri: redirectUri,
        code_verifier: verifier }, XERO_CONNECT_SCOPES, signal);
      const account = await getAccount(credentials.accessToken, signal);
      return { subject: account.sub, email: account.email_verified === false ? null : account.email?.toLowerCase() ?? null,
        credentials: { ...credentials, subject: account.sub } };
    },
    async refresh(previous: WorkspaceCredentials, caller?: AbortSignal) {
      const credential = refreshable(previous);
      const signal = deadline(caller);
      const rotated = await exchangeToken({ grant_type: "refresh_token", refresh_token: credential.refreshToken }, credential.scopes, signal);
      return { ...rotated, subject: credential.subject };
    },
    async validateRefreshed(credential: WorkspaceCredentials, caller?: AbortSignal) {
      const account = await getAccount(credential.accessToken, deadline(caller));
      if (account.sub !== credential.subject) throw new GoogleWorkspaceOAuthError("invalid_grant");
    },
    revoke,
    discardRotated: revoke,
  };
}
