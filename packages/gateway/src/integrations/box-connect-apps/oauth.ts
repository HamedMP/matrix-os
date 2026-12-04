import { BOX_CONNECT_CALLBACK_PATH } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { GoogleWorkspaceOAuthError, type WorkspaceCredentials } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";

export const BOX_API_ORIGIN = "https://api.box.com";
export const BOX_CONNECT_SCOPE = "root_readwrite";
const tokenString = z.string().min(1).max(16_384).regex(/^[^\s\x00-\x1f\x7f]+$/);
const boxId = z.string().regex(/^\d{1,32}$/);
const tokenReply = z.object({
  access_token: tokenString,
  refresh_token: tokenString,
  expires_in: z.number().int().min(1).max(86_400),
  token_type: z.string().regex(/^bearer$/i),
  scope: z.string().max(4096).optional(),
  restricted_to: z.array(z.unknown()).optional(),
});
const accountReply = z.object({
  id: boxId,
  login: z.email().max(254).nullish(),
  name: z.string().trim().min(1).max(255).nullish(),
  enterprise: z.object({ id: boxId }).nullish(),
});
const oauthError = z.object({ error: z.string().max(100) });
const identityUrl = BOX_API_ORIGIN + "/2.0/users/me?fields=id,login,name,enterprise";

function requestSignal(caller?: AbortSignal) {
  const timeout = AbortSignal.timeout(10_000);
  return caller ? AbortSignal.any([caller, timeout]) : timeout;
}

export function createBoxConnectOAuth(options: {
  clientId: string; clientSecret: string; redirectUri: string; fetcher?: typeof fetch; now?: () => number;
}) {
  const { clientId, clientSecret, redirectUri, fetcher = fetch, now = Date.now } = options;
  const callback = new URL(redirectUri);
  if (!tokenString.max(512).safeParse(clientId).success || !tokenString.max(4096).safeParse(clientSecret).success
    || callback.protocol !== "https:" || callback.pathname !== BOX_CONNECT_CALLBACK_PATH
    || callback.username || callback.password || callback.hash || callback.search) throw new GoogleWorkspaceOAuthError();

  function postForm(path: "/oauth2/token" | "/oauth2/revoke", params: Record<string, string>, signal: AbortSignal) {
    return withinIntegrationDeadline(() => fetcher(BOX_API_ORIGIN + path, {
      method: "POST", redirect: "error", signal,
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ ...params, client_id: clientId, client_secret: clientSecret }).toString(),
    }), signal);
  }

  async function exchangeToken(params: Record<string, string>, signal: AbortSignal) {
    const response = await postForm("/oauth2/token", params, signal);
    if (!response.ok) {
      if (response.status === 400) {
        const error = oauthError.safeParse(await readGoogleWorkspaceJson(response, 8192, signal));
        if (error.success && error.data.error === "invalid_grant") throw new GoogleWorkspaceOAuthError("invalid_grant");
      } else {
        discardGoogleWorkspaceBody(response.body);
      }
      throw new GoogleWorkspaceOAuthError();
    }
    const token = tokenReply.safeParse(await readGoogleWorkspaceJson(response, 64 * 1024, signal));
    if (!token.success) throw new GoogleWorkspaceOAuthError();
    return token.data;
  }

  async function accountFor(accessToken: string, signal: AbortSignal) {
    const response = await withinIntegrationDeadline(() => fetcher(identityUrl, {
      method: "GET", redirect: "error", signal, headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
    }), signal);
    if (!response.ok) {
      discardGoogleWorkspaceBody(response.body);
      if (response.status === 401 || response.status === 403) throw new GoogleWorkspaceOAuthError("consent_required");
      throw new GoogleWorkspaceOAuthError();
    }
    const account = accountReply.safeParse(await readGoogleWorkspaceJson(response, 64 * 1024, signal));
    if (!account.success) throw new GoogleWorkspaceOAuthError("consent_required");
    return account.data;
  }

  function scopedToken(token: z.infer<typeof tokenReply>) {
    // Box's token response may omit scope. The confidential app requests one scope at consent.
    return !token.restricted_to?.length && (token.scope === undefined || token.scope.trim() === BOX_CONNECT_SCOPE);
  }

  function credentialsFor(token: z.infer<typeof tokenReply>, account: z.infer<typeof accountReply>) {
    return { clientId, subject: account.id, workspaceId: account.enterprise?.id ?? null,
      accessToken: token.access_token, refreshToken: token.refresh_token,
      expiresAt: now() + token.expires_in * 1000, scopes: [BOX_CONNECT_SCOPE] };
  }

  function boxCredential(credential: WorkspaceCredentials) {
    if (!("refreshToken" in credential) || credential.clientId !== clientId || !credential.subject
      || !boxId.safeParse(credential.subject).success || !("workspaceId" in credential) || credential.workspaceId === undefined) {
      throw new GoogleWorkspaceOAuthError("consent_required");
    }
    return credential;
  }

  async function revoke(previous: WorkspaceCredentials, caller?: AbortSignal) {
    const credential = boxCredential(previous);
    // Box supports revoking the refresh token directly, including after access expiry.
    const response = await postForm("/oauth2/revoke", { token: credential.refreshToken }, requestSignal(caller));
    discardGoogleWorkspaceBody(response.body);
    if (!response.ok) throw new GoogleWorkspaceOAuthError();
  }

  return {
    authorize(state: string) {
      const url = new URL("https://account.box.com/api/oauth2/authorize");
      url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, state,
        response_type: "code", scope: BOX_CONNECT_SCOPE }).toString();
      return url.href;
    },
    async exchange(code: string, _verifier: string, caller?: AbortSignal) {
      const signal = requestSignal(caller);
      const token = await exchangeToken({ grant_type: "authorization_code", code, redirect_uri: redirectUri }, signal);
      if (!scopedToken(token)) throw new GoogleWorkspaceOAuthError("consent_required");
      const account = await accountFor(token.access_token, signal);
      return { subject: account.id, email: account.login?.toLowerCase() ?? null, displayName: account.name?.slice(0, 100),
        credentials: credentialsFor(token, account) };
    },
    async refresh(previous: WorkspaceCredentials, caller?: AbortSignal) {
      const credential = boxCredential(previous);
      if (!credential.scopes.includes(BOX_CONNECT_SCOPE)) throw new GoogleWorkspaceOAuthError("consent_required");
      const token = await exchangeToken({ grant_type: "refresh_token", refresh_token: credential.refreshToken }, requestSignal(caller));
      return { ...credential, accessToken: token.access_token, refreshToken: token.refresh_token,
        expiresAt: now() + token.expires_in * 1000,
        scopes: scopedToken(token) && token.refresh_token !== credential.refreshToken ? [BOX_CONNECT_SCOPE] : [] };
    },
    async validateRefreshed(previous: WorkspaceCredentials, caller?: AbortSignal) {
      const credential = boxCredential(previous);
      if (!credential.scopes.includes(BOX_CONNECT_SCOPE)) throw new GoogleWorkspaceOAuthError("invalid_grant");
      const account = await accountFor(credential.accessToken, requestSignal(caller));
      if (account.id !== credential.subject || (account.enterprise?.id ?? null) !== credential.workspaceId) {
        throw new GoogleWorkspaceOAuthError("invalid_grant");
      }
    },
    revoke,
    discardRotated: revoke,
  };
}
