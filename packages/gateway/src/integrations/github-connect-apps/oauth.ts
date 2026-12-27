import { createHash } from "node:crypto";
import { GITHUB_CONNECT_CALLBACK_PATH } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { GitHubConnectCredentialsSchema, GoogleWorkspaceOAuthError, type WorkspaceCredentials } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import { GITHUB_API_HEADERS, GITHUB_API_ORIGIN, GITHUB_CONNECT_SCOPES, githubAccessToken, githubConnectDeadline, githubConnectFetch } from "./transport.js";

const authorizeUrl = "https://github.com/login/oauth/authorize";
const tokenUrl = "https://github.com/login/oauth/access_token";
const responseCap = 64 * 1024;
const appId = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
const appSecret = z.string().min(1).max(512).regex(/^[^\s\x00-\x1f\x7f]+$/);
const immutableId = z.number().int().positive();
const oauthError = z.object({ error: z.string().max(128) });
const tokenReply = z.object({ access_token: githubAccessToken, token_type: z.string().regex(/^bearer$/i),
  scope: z.string().max(1024), expires_in: z.number().int().positive().max(604_800).optional(),
  refresh_token: z.string().max(512).regex(/^ghr_[A-Za-z0-9]+$/).optional(),
  refresh_token_expires_in: z.number().int().positive().max(31_622_400).optional(),
});
const userReply = z.object({ id: immutableId, login: z.string().min(1).max(100).regex(/^[A-Za-z0-9_-]+$/), email: z.email().max(254).nullish() });
const tokenCheck = z.object({ user: z.object({ id: immutableId }), scopes: z.array(z.string().max(128)).max(32) });
const optionalScopes = new Set(["repo", "notifications", "offline_access"]);

function validateScopes(scopes: readonly string[]) {
  if (!scopes.includes("repo") || scopes.some(scope => !optionalScopes.has(scope))) {
    throw new GoogleWorkspaceOAuthError("consent_required");
  }
  return [...new Set(scopes)];
}

type GitHubCredential = z.infer<typeof GitHubConnectCredentialsSchema>;

export function createGitHubConnectOAuth(options: {
  clientId: string; clientSecret: string; redirectUri: string; fetcher?: typeof fetch; now?: () => number;
}) {
  const { clientId, clientSecret, redirectUri, fetcher = fetch, now = Date.now } = options;
  const callback = new URL(redirectUri);
  if (!appId.safeParse(clientId).success || !appSecret.safeParse(clientSecret).success
    || callback.protocol !== "https:" || callback.pathname !== GITHUB_CONNECT_CALLBACK_PATH
    || callback.username || callback.password || callback.hash || callback.search) throw new GoogleWorkspaceOAuthError();
  const appEndpoint = `${GITHUB_API_ORIGIN}/applications/${encodeURIComponent(clientId)}`;
  const appHeaders = { ...GITHUB_API_HEADERS, "Content-Type": "application/json", Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}` };

  function credentialForApp(value: WorkspaceCredentials): GitHubCredential {
    const credential = GitHubConnectCredentialsSchema.safeParse(value);
    if (!credential.success || credential.data.clientId !== clientId
      || !githubAccessToken.safeParse(credential.data.accessToken).success) {
      throw new GoogleWorkspaceOAuthError("consent_required");
    }
    return credential.data;
  }

  function appTokenRequest(kind: "token" | "grant", method: "POST" | "DELETE", accessToken: string, signal: AbortSignal) {
    return githubConnectFetch(fetcher, `${appEndpoint}/${kind}`, { method, headers: appHeaders,
      body: JSON.stringify({ access_token: accessToken }) }, signal);
  }

  async function check(credential: GitHubCredential, signal: AbortSignal) {
    const response = await appTokenRequest("token", "POST", credential.accessToken, signal);
    if (response.status === 404) {
      discardGoogleWorkspaceBody(response.body);
      return null;
    }
    if (!response.ok) {
      discardGoogleWorkspaceBody(response.body);
      throw new GoogleWorkspaceOAuthError();
    }
    const result = tokenCheck.safeParse(await readGoogleWorkspaceJson(response, responseCap, signal));
    if (!result.success) throw new GoogleWorkspaceOAuthError();
    if (String(result.data.user.id) !== credential.subject) throw new GoogleWorkspaceOAuthError("invalid_grant");
    return result.data.scopes;
  }

  async function deleteToken(accessToken: string, signal: AbortSignal) {
    const response = await appTokenRequest("token", "DELETE", accessToken, signal);
    discardGoogleWorkspaceBody(response.body);
    if (response.status !== 204 && response.status !== 404) throw new GoogleWorkspaceOAuthError();
  }

  async function discardToken(accessToken: string) {
    try { await deleteToken(accessToken, githubConnectDeadline()); }
    catch (error: unknown) {
      console.warn("[github-connect] Unused grant cleanup failed", error instanceof Error ? error.name : "UnknownError");
    }
  }

  async function exchangeToken(params: Record<string, string>, signal: AbortSignal, prior?: GitHubCredential) {
    const response = await githubConnectFetch(fetcher, tokenUrl, { method: "POST", headers: {
      Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded",
    }, body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...params }) }, signal);
    if (!response.ok && response.status !== 400) {
      discardGoogleWorkspaceBody(response.body);
      throw new GoogleWorkspaceOAuthError();
    }
    const data = await readGoogleWorkspaceJson(response, responseCap, signal);
    const error = oauthError.safeParse(data);
    if (error.success) {
      throw new GoogleWorkspaceOAuthError(error.data.error === "bad_refresh_token" ? "invalid_grant"
        : error.data.error === "bad_verification_code" ? "consent_required" : "unavailable");
    }
    const parsed = tokenReply.safeParse(data);
    if (!response.ok || !parsed.success) throw new GoogleWorkspaceOAuthError();
    const value = parsed.data;
    const partialRotation = [value.expires_in, value.refresh_token, value.refresh_token_expires_in].filter(value => value !== undefined).length;
    try {
      const scopes = validateScopes(value.scope.split(/[,\s]+/).filter(Boolean));
      if (value.expires_in && value.refresh_token && value.refresh_token_expires_in) return {
        clientId, accessToken: value.access_token, scopes, refreshToken: value.refresh_token,
        expiresAt: now() + value.expires_in * 1_000, refreshExpiresAt: now() + value.refresh_token_expires_in * 1_000,
      };
      if (partialRotation || (prior && "refreshToken" in prior)) throw new GoogleWorkspaceOAuthError();
      return { clientId, accessToken: value.access_token, scopes };
    } catch (error: unknown) {
      if (value.access_token !== prior?.accessToken) await discardToken(value.access_token);
      throw error;
    }
  }

  async function rotate(credential: GitHubCredential, signal: AbortSignal): Promise<GitHubCredential> {
    if (!("refreshToken" in credential) || !credential.refreshToken || credential.refreshExpiresAt <= now()) {
      throw new GoogleWorkspaceOAuthError("invalid_grant");
    }
    const refreshed = await exchangeToken({ grant_type: "refresh_token", refresh_token: credential.refreshToken }, signal, credential);
    return { ...refreshed, subject: credential.subject };
  }

  return {
    authorize(state: string, verifier: string) {
      const url = new URL(authorizeUrl);
      url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, state, scope: GITHUB_CONNECT_SCOPES.join(" "),
        code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url") }).toString();
      return url.href;
    },
    async exchange(code: string, verifier: string, caller?: AbortSignal) {
      const signal = githubConnectDeadline(caller);
      const credentials = await exchangeToken({ code, code_verifier: verifier, redirect_uri: redirectUri }, signal);
      try {
        const response = await githubConnectFetch(fetcher, `${GITHUB_API_ORIGIN}/user`, { method: "GET", headers: {
          ...GITHUB_API_HEADERS, Authorization: `Bearer ${credentials.accessToken}`,
        } }, signal);
        if (!response.ok) {
          discardGoogleWorkspaceBody(response.body);
          throw new GoogleWorkspaceOAuthError();
        }
        const parsed = userReply.safeParse(await readGoogleWorkspaceJson(response, responseCap, signal));
        if (!parsed.success) throw new GoogleWorkspaceOAuthError("consent_required");
        const subject = String(parsed.data.id);
        return { subject, email: parsed.data.email?.toLowerCase() ?? null, displayName: parsed.data.login, credentials: { ...credentials, subject } };
      } catch (error: unknown) {
        await discardToken(credentials.accessToken);
        throw error;
      }
    },
    async refresh(stored: WorkspaceCredentials, caller?: AbortSignal) {
      const credential = credentialForApp(stored);
      const signal = githubConnectDeadline(caller);
      if ("refreshToken" in credential) return rotate(credential, signal);
      const scopes = await check(credential, signal);
      if (!scopes) throw new GoogleWorkspaceOAuthError("invalid_grant");
      return { ...credential, scopes: validateScopes(scopes) };
    },
    async prepareRevocation(stored: WorkspaceCredentials, caller?: AbortSignal): Promise<GitHubCredential | null> {
      const credential = credentialForApp(stored);
      const signal = githubConnectDeadline(caller);
      if (! ("refreshToken" in credential) || await check(credential, signal)) return credential;
      try { return await rotate(credential, signal); }
      catch (error: unknown) {
        if (error instanceof GoogleWorkspaceOAuthError && error.code === "invalid_grant") return null;
        throw error;
      }
    },
    async revoke(stored: WorkspaceCredentials, caller?: AbortSignal) {
      const credential = credentialForApp(stored);
      const signal = githubConnectDeadline(caller);
      const response = await appTokenRequest("grant", "DELETE", credential.accessToken, signal);
      discardGoogleWorkspaceBody(response.body);
      if (response.status === 204) return;
      if ([404, 422].includes(response.status) && await check(credential, signal) === null && !("refreshToken" in credential)) return;
      throw new GoogleWorkspaceOAuthError();
    },
    async discardRotated(stored: WorkspaceCredentials) {
      return discardToken(credentialForApp(stored).accessToken);
    },
  };
}
