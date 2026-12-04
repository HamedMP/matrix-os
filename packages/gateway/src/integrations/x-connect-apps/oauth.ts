import { createHash } from "node:crypto";
import { X_CONNECT_CALLBACK_PATH } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { GoogleWorkspaceOAuthError, type WorkspaceCredentials } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";

export const X_API_ORIGIN = "https://api.x.com";
export const X_PROFILE_ENDPOINT = X_API_ORIGIN + "/2/users/me";
export const X_READ_SCOPES = ["tweet.read", "users.read"] as const;
export const X_WRITE_SCOPE = "tweet.write";
export const X_CONNECT_SCOPES = [...X_READ_SCOPES, X_WRITE_SCOPE, "offline.access"] as const;
const tokenString = z.string().min(1).max(16_384).regex(/^[!-~]+$/);
const subjectSchema = z.string().regex(/^[0-9]{1,19}$/);
const tokenSchema = z.object({ access_token: tokenString, refresh_token: tokenString,
  expires_in: z.number().int().min(1).max(604_800), token_type: z.string().regex(/^bearer$/i),
  scope: z.string().max(4096).optional() });
const profileSchema = z.object({ data: z.object({ id: subjectSchema, username: z.string().regex(/^[A-Za-z0-9_]{1,15}$/) }) });
const tokenError = z.object({ error: z.string().max(64) });
const responseCap = 64 * 1024;

function providerDeadline(caller?: AbortSignal): AbortSignal {
  const deadline = AbortSignal.timeout(10_000);
  return caller ? AbortSignal.any([caller, deadline]) : deadline;
}

export function xProfileSubject(data: unknown): string | undefined {
  return profileSchema.safeParse(data).data?.data.id;
}

export function createXConnectOAuth(options: {
  clientId: string; clientSecret: string; redirectUri: string; fetcher?: typeof fetch; now?: () => number;
}) {
  const { clientId, clientSecret, redirectUri, fetcher = fetch, now = Date.now } = options;
  const callback = new URL(redirectUri);
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(clientId) || !tokenString.max(4096).safeParse(clientSecret).success
    || callback.protocol !== "https:" || callback.pathname !== X_CONNECT_CALLBACK_PATH
    || callback.username || callback.password || callback.hash || callback.search) throw new GoogleWorkspaceOAuthError();
  const headers = { Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
    "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" };

  function postForm(path: "/2/oauth2/token" | "/2/oauth2/revoke", fields: Record<string, string>, signal: AbortSignal) {
    return withinIntegrationDeadline(() => fetcher(X_API_ORIGIN + path, {
      method: "POST", redirect: "error", signal, headers, body: new URLSearchParams(fields).toString(),
    }), signal);
  }

  async function exchangeToken(fields: Record<string, string>, signal: AbortSignal) {
    const response = await postForm("/2/oauth2/token", fields, signal);
    if (!response.ok) {
      if (response.status === 400) {
        const error = tokenError.safeParse(await readGoogleWorkspaceJson(response, 8192, signal));
        if (error.data?.error === "invalid_grant") throw new GoogleWorkspaceOAuthError("invalid_grant");
      } else {
        discardGoogleWorkspaceBody(response.body);
      }
      throw new GoogleWorkspaceOAuthError();
    }
    const token = tokenSchema.safeParse(await readGoogleWorkspaceJson(response, responseCap, signal));
    if (!token.success) throw new GoogleWorkspaceOAuthError();
    return token.data;
  }

  function scopedCredentials(token: z.infer<typeof tokenSchema>, previousScopes: readonly string[] = []) {
    const granted = token.scope?.trim().split(/\s+/) ?? previousScopes;
    const valid = X_CONNECT_SCOPES.every(scope => granted.includes(scope));
    if (!valid && !previousScopes.length) throw new GoogleWorkspaceOAuthError("consent_required");
    return { clientId, accessToken: token.access_token, refreshToken: token.refresh_token,
      expiresAt: now() + token.expires_in * 1000, scopes: valid ? [...X_CONNECT_SCOPES] : [] };
  }

  async function currentAccount(accessToken: string, signal: AbortSignal) {
    const response = await withinIntegrationDeadline(() => fetcher(X_PROFILE_ENDPOINT, {
      method: "GET", redirect: "error", signal, headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
    }), signal);
    if (!response.ok) {
      discardGoogleWorkspaceBody(response.body);
      throw new GoogleWorkspaceOAuthError();
    }
    const profile = profileSchema.safeParse(await readGoogleWorkspaceJson(response, responseCap, signal));
    if (!profile.success) throw new GoogleWorkspaceOAuthError("consent_required");
    return profile.data.data;
  }

  function matchingGrant(previous: WorkspaceCredentials) {
    if (!("refreshToken" in previous) || previous.clientId !== clientId || !subjectSchema.safeParse(previous.subject).success) {
      throw new GoogleWorkspaceOAuthError("consent_required");
    }
    return previous;
  }

  async function revoke(previous: WorkspaceCredentials, caller?: AbortSignal) {
    const prior = matchingGrant(previous);
    const signal = providerDeadline(caller);
    for (const token of [prior.refreshToken, prior.accessToken]) {
      const response = await postForm("/2/oauth2/revoke", { token }, signal);
      discardGoogleWorkspaceBody(response.body);
      if (!response.ok) throw new GoogleWorkspaceOAuthError();
    }
  }

  return {
    authorize(state: string, verifier: string) {
      const url = new URL("https://x.com/i/oauth2/authorize");
      url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, state, response_type: "code",
        scope: X_CONNECT_SCOPES.join(" "), code_challenge_method: "S256",
        code_challenge: createHash("sha256").update(verifier).digest("base64url") }).toString();
      return url.href;
    },
    async exchange(code: string, verifier: string, caller?: AbortSignal) {
      const signal = providerDeadline(caller);
      const token = await exchangeToken({ grant_type: "authorization_code", code, redirect_uri: redirectUri,
        code_verifier: verifier }, signal);
      const credentials = scopedCredentials(token);
      const account = await currentAccount(credentials.accessToken, signal);
      return { subject: account.id, email: null, displayName: `@${account.username}`,
        credentials: { ...credentials, subject: account.id } };
    },
    async refresh(previous: WorkspaceCredentials, caller?: AbortSignal) {
      const prior = matchingGrant(previous);
      const signal = providerDeadline(caller);
      const token = await exchangeToken({ grant_type: "refresh_token", refresh_token: prior.refreshToken }, signal);
      return { ...scopedCredentials(token, prior.scopes), subject: prior.subject };
    },
    async validateRefreshed(credential: WorkspaceCredentials, caller?: AbortSignal) {
      const scopes: readonly string[] = credential.scopes;
      if (!X_CONNECT_SCOPES.every(scope => scopes.includes(scope))) throw new GoogleWorkspaceOAuthError("invalid_grant");
      const account = await currentAccount(credential.accessToken, providerDeadline(caller));
      if (account.id !== credential.subject) throw new GoogleWorkspaceOAuthError("invalid_grant");
    },
    revoke,
    discardRotated: revoke,
  };
}
