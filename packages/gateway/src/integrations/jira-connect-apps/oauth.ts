import { JIRA_CONNECT_CALLBACK_PATH } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { GoogleWorkspaceOAuthError, type WorkspaceCredentials } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";

const issuer = "https://auth.atlassian.com";
export const JIRA_API_ORIGIN = "https://api.atlassian.com";
export const JIRA_READ_SCOPE = "read:jira-work";
export const JIRA_WRITE_SCOPE = "write:jira-work";
export const JIRA_CONNECT_SCOPES = ["read:me", JIRA_READ_SCOPE, JIRA_WRITE_SCOPE] as const;
const tokenString = z.string().min(1).max(16_384).regex(/^[^\s\x00-\x1f\x7f]+$/);
const accountId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/);
const tokenReply = z.object({ access_token: tokenString, refresh_token: tokenString, expires_in: z.number().int().min(1).max(604_800),
  scope: z.string().max(4096).optional(), token_type: z.string().regex(/^bearer$/i).optional() });
const accountReply = z.object({ account_id: accountId, account_status: z.literal("active"),
  account_type: z.literal("atlassian"), email: z.email().max(254).nullish(), name: z.string().trim().min(1).max(100).optional() });
const errorReply = z.object({ error: z.string().max(64) });

export function createJiraConnectOAuth(options: {
  clientId: string; clientSecret: string; redirectUri: string; fetcher?: typeof fetch; now?: () => number;
}) {
  const { clientId, clientSecret, redirectUri, fetcher = fetch, now = Date.now } = options;
  const callback = new URL(redirectUri);
  if (!tokenString.max(512).safeParse(clientId).success || !tokenString.max(4096).safeParse(clientSecret).success
    || callback.protocol !== "https:" || callback.pathname !== JIRA_CONNECT_CALLBACK_PATH
    || callback.username || callback.password || callback.hash || callback.search) throw new GoogleWorkspaceOAuthError();

  async function exchangeToken(params: Record<string, string>, signal: AbortSignal, priorScopes?: readonly string[]) {
    const response = await withinIntegrationDeadline(() => fetcher(issuer + "/oauth/token", {
      method: "POST", redirect: "error", signal,
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ ...params, client_id: clientId, client_secret: clientSecret }),
    }), signal);
    if (!response.ok) {
      if (response.status === 400 || response.status === 403) {
        const error = errorReply.safeParse(await readGoogleWorkspaceJson(response, 8192, signal));
        if (error.success && error.data.error === "invalid_grant") throw new GoogleWorkspaceOAuthError("invalid_grant");
      } else {
        discardGoogleWorkspaceBody(response.body);
      }
      throw new GoogleWorkspaceOAuthError();
    }
    const result = tokenReply.safeParse(await readGoogleWorkspaceJson(response, 64 * 1024, signal));
    if (!result.success) throw new GoogleWorkspaceOAuthError();
    const token = result.data;
    const scopes = token.scope?.trim().split(/\s+/) ?? priorScopes ?? [];
    if (!JIRA_CONNECT_SCOPES.every(scope => scopes.includes(scope))) throw new GoogleWorkspaceOAuthError("consent_required");
    return { clientId, accessToken: token.access_token, refreshToken: token.refresh_token,
      expiresAt: now() + token.expires_in * 1000, scopes: [...JIRA_CONNECT_SCOPES] };
  }

  return {
    // Atlassian documents server-side client authentication and user-bound state.
    authorize(state: string) {
      const url = new URL("/authorize", issuer);
      url.search = new URLSearchParams({ audience: "api.atlassian.com", client_id: clientId, redirect_uri: redirectUri,
        state, response_type: "code", prompt: "consent", scope: [...JIRA_CONNECT_SCOPES, "offline_access"].join(" ") }).toString();
      return url.href;
    },
    async exchange(code: string, _verifier: string, caller?: AbortSignal) {
      const timeout = AbortSignal.timeout(10_000);
      const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
      const credentials = await exchangeToken({ grant_type: "authorization_code", code, redirect_uri: redirectUri }, signal);
      const response = await withinIntegrationDeadline(() => fetcher(JIRA_API_ORIGIN + "/me", {
        method: "GET", redirect: "error", signal, headers: { Authorization: `Bearer ${credentials.accessToken}`, Accept: "application/json" },
      }), signal);
      if (!response.ok) {
        discardGoogleWorkspaceBody(response.body);
        throw new GoogleWorkspaceOAuthError("consent_required");
      }
      const account = accountReply.safeParse(await readGoogleWorkspaceJson(response, 64 * 1024, signal));
      if (!account.success) throw new GoogleWorkspaceOAuthError("consent_required");
      const subject = account.data.account_id;
      return { subject, email: account.data.email?.toLowerCase() ?? null, displayName: account.data.name,
        credentials: { ...credentials, subject } };
    },
    async refresh(previous: WorkspaceCredentials, caller?: AbortSignal) {
      if (!("refreshToken" in previous) || previous.clientId !== clientId || !accountId.safeParse(previous.subject).success) {
        throw new GoogleWorkspaceOAuthError("consent_required");
      }
      const timeout = AbortSignal.timeout(10_000);
      const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
      const next = await exchangeToken({ grant_type: "refresh_token", refresh_token: previous.refreshToken }, signal, previous.scopes);
      return { ...next, subject: previous.subject };
    },
    // Atlassian 3LO grant removal takes place through the user's Connected Apps page.
  };
}
