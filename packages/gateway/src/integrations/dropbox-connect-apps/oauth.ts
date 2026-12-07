import { createHash } from "node:crypto";
import { DROPBOX_CONNECT_CALLBACK_PATH } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { GoogleWorkspaceOAuthError, type WorkspaceCredentials } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";

export const DROPBOX_API_ORIGIN = "https://api.dropboxapi.com";
export const DROPBOX_READ_SCOPE = "files.metadata.read";
export const DROPBOX_WRITE_SCOPE = "files.content.write";
export const DROPBOX_CONNECT_SCOPES = ["account_info.read", DROPBOX_READ_SCOPE, DROPBOX_WRITE_SCOPE] as const;
const tokenString = z.string().min(1).max(16_384).regex(/^[^\s\x00-\x1f\x7f]+$/);
const accountId = z.string().regex(/^dbid:[A-Za-z0-9_-]{1,120}$/);
const tokenReply = z.object({
  access_token: tokenString,
  refresh_token: tokenString.optional(),
  expires_in: z.number().int().min(1).max(604_800),
  scope: z.string().max(4096).optional(),
  token_type: z.string().regex(/^bearer$/i),
  account_id: accountId.optional(),
});
const accountReply = z.object({
  account_id: accountId,
  disabled: z.literal(false),
  email: z.email().max(254),
  email_verified: z.boolean(),
  name: z.object({ display_name: z.string().trim().min(1).max(100) }).optional(),
});
const oauthError = z.object({ error: z.string().max(100) });

function requestSignal(caller?: AbortSignal) {
  const timeout = AbortSignal.timeout(10_000);
  return caller ? AbortSignal.any([caller, timeout]) : timeout;
}

export function createDropboxConnectOAuth(options: {
  clientId: string; clientSecret: string; redirectUri: string; fetcher?: typeof fetch; now?: () => number;
}) {
  const { clientId, clientSecret, redirectUri, fetcher = fetch, now = Date.now } = options;
  const callback = new URL(redirectUri);
  if (!tokenString.max(512).safeParse(clientId).success || !tokenString.max(4096).safeParse(clientSecret).success
    || callback.protocol !== "https:" || callback.pathname !== DROPBOX_CONNECT_CALLBACK_PATH
    || callback.username || callback.password || callback.hash || callback.search) throw new GoogleWorkspaceOAuthError();

  async function exchangeToken(params: Record<string, string>, signal: AbortSignal) {
    const response = await withinIntegrationDeadline(() => fetcher(DROPBOX_API_ORIGIN + "/oauth2/token", {
      method: "POST", redirect: "error", signal,
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ ...params, client_id: clientId, client_secret: clientSecret }).toString(),
    }), signal);
    if (!response.ok) {
      if (response.status === 400) {
        const error = oauthError.safeParse(await readGoogleWorkspaceJson(response, 8192, signal));
        if (error.success && error.data.error === "invalid_grant") throw new GoogleWorkspaceOAuthError("invalid_grant");
      } else {
        discardGoogleWorkspaceBody(response.body);
      }
      throw new GoogleWorkspaceOAuthError();
    }
    const result = tokenReply.safeParse(await readGoogleWorkspaceJson(response, 64 * 1024, signal));
    if (!result.success) throw new GoogleWorkspaceOAuthError();
    return result.data;
  }

  async function accountFor(accessToken: string, signal: AbortSignal, expectedId?: string) {
    const response = await withinIntegrationDeadline(() => fetcher(DROPBOX_API_ORIGIN + "/2/users/get_current_account", {
      method: "POST", redirect: "error", signal, headers: { Authorization: `Bearer ${accessToken}` },
    }), signal);
    if (!response.ok) {
      discardGoogleWorkspaceBody(response.body);
      if (response.status === 401 || response.status === 403) throw new GoogleWorkspaceOAuthError("consent_required");
      throw new GoogleWorkspaceOAuthError();
    }
    const account = accountReply.safeParse(await readGoogleWorkspaceJson(response, 64 * 1024, signal));
    if (!account.success || (expectedId !== undefined && account.data.account_id !== expectedId)) {
      throw new GoogleWorkspaceOAuthError("consent_required");
    }
    return account.data;
  }

  function scopedCredentials(token: z.infer<typeof tokenReply>, previous?: {
    scopes: readonly string[]; refreshToken: string;
  }) {
    const scopes = token.scope?.trim().split(/\s+/) ?? previous?.scopes ?? [];
    const refreshToken = token.refresh_token ?? previous?.refreshToken;
    if (!refreshToken || !DROPBOX_CONNECT_SCOPES.every(scope => scopes.includes(scope))) {
      throw new GoogleWorkspaceOAuthError("consent_required");
    }
    return { clientId, accessToken: token.access_token, refreshToken, expiresAt: now() + token.expires_in * 1000,
      scopes: [...DROPBOX_CONNECT_SCOPES] };
  }

  function refreshable(credential: WorkspaceCredentials) {
    if (!("refreshToken" in credential) || !("expiresAt" in credential) || credential.clientId !== clientId || !credential.subject
      || !accountId.safeParse(credential.subject).success) throw new GoogleWorkspaceOAuthError("consent_required");
    return { ...credential, subject: credential.subject };
  }

  async function refreshTokenFor(previous: ReturnType<typeof refreshable>, signal: AbortSignal) {
    const token = await exchangeToken({ grant_type: "refresh_token", refresh_token: previous.refreshToken }, signal);
    if (token.account_id && token.account_id !== previous.subject) throw new GoogleWorkspaceOAuthError("consent_required");
    return token;
  }

  async function revokeToken(accessToken: string, signal: AbortSignal) {
    const response = await withinIntegrationDeadline(() => fetcher(DROPBOX_API_ORIGIN + "/2/auth/token/revoke", {
      method: "POST", redirect: "error", signal, headers: { Authorization: `Bearer ${accessToken}` },
    }), signal);
    discardGoogleWorkspaceBody(response.body);
    if (response.ok) return true;
    if (response.status === 401) return false;
    throw new GoogleWorkspaceOAuthError();
  }

  return {
    authorize(state: string, verifier: string) {
      const url = new URL("https://www.dropbox.com/oauth2/authorize");
      url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, state, response_type: "code",
        scope: DROPBOX_CONNECT_SCOPES.join(" "), token_access_type: "offline", code_challenge_method: "S256",
        code_challenge: createHash("sha256").update(verifier).digest("base64url") }).toString();
      return url.href;
    },
    async exchange(code: string, verifier: string, caller?: AbortSignal) {
      const signal = requestSignal(caller);
      const token = await exchangeToken({ grant_type: "authorization_code", code, redirect_uri: redirectUri,
        code_verifier: verifier }, signal);
      const credentials = scopedCredentials(token);
      const account = await accountFor(credentials.accessToken, signal, token.account_id);
      const subject = account.account_id;
      return { subject, email: account.email_verified ? account.email.toLowerCase() : null,
        displayName: account.name?.display_name, credentials: { ...credentials, subject } };
    },
    async refresh(previous: WorkspaceCredentials, caller?: AbortSignal) {
      const credential = refreshable(previous);
      const signal = requestSignal(caller);
      const token = await refreshTokenFor(credential, signal);
      const credentials = scopedCredentials(token, credential);
      await accountFor(credentials.accessToken, signal, credential.subject);
      return { ...credentials, subject: credential.subject };
    },
    async revoke(previous: WorkspaceCredentials, caller?: AbortSignal) {
      const credential = refreshable(previous);
      const signal = requestSignal(caller);
      if (credential.expiresAt > now() && await revokeToken(credential.accessToken, signal)) return;
      let accessToken: string;
      try {
        const token = await refreshTokenFor(credential, signal);
        accessToken = token.access_token;
        if (!token.account_id) await accountFor(accessToken, signal, credential.subject);
      } catch (error: unknown) {
        if (error instanceof GoogleWorkspaceOAuthError && error.code === "invalid_grant") return;
        throw error;
      }
      if (!await revokeToken(accessToken, signal)) throw new GoogleWorkspaceOAuthError();
    },
  };
}
