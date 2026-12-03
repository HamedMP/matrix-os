import { SLACK_CONNECT_CALLBACK_PATH } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { GoogleWorkspaceOAuthError, type WorkspaceCredentials } from "../google-workspace/oauth.js";
import { requestSlackConnectJson, SLACK_CONNECT_SCOPES, slackConnectDeadline, slackUserAccessToken } from "./transport.js";

const endpoint = "https://slack.com/api/";
const responseCap = 64 * 1024;
const clientIdFormat = /^\d{1,32}\.\d{1,32}$/;
const workspaceId = z.string().max(64).regex(/^T[A-Z0-9]+$/);
const userId = z.string().max(64).regex(/^[UW][A-Z0-9]+$/);
const tokenReply = z.object({ ok: z.literal(true), is_enterprise_install: z.literal(false).optional(),
  team: z.object({ id: workspaceId }),
  authed_user: z.object({ id: userId, token_type: z.literal("user"), access_token: slackUserAccessToken,
    scope: z.string().max(4096), refresh_token: z.never().optional(), expires_in: z.never().optional() }),
});
const authReply = z.object({ ok: z.literal(true), team_id: workspaceId, user_id: userId, bot_id: z.never().optional(),
  team: z.string().max(256).optional(), user: z.string().max(256).optional() });
const revokeReply = z.object({ ok: z.literal(true), revoked: z.literal(true) });
const revokedErrors = new Set(["token_revoked", "token_expired"]);

export function createSlackConnectOAuth(options: {
  clientId: string; clientSecret: string; redirectUri: string; fetcher?: typeof fetch;
}) {
  const { clientId, clientSecret, redirectUri, fetcher = fetch } = options;
  const callback = new URL(redirectUri);
  if (!clientIdFormat.test(clientId) || !/^[^\s\x00-\x1f\x7f]{1,512}$/.test(clientSecret)
    || callback.protocol !== "https:" || callback.pathname !== SLACK_CONNECT_CALLBACK_PATH
    || callback.username || callback.password || callback.hash || callback.search) throw new GoogleWorkspaceOAuthError();

  function checkToken(credentials: WorkspaceCredentials) {
    if (credentials.clientId !== clientId || !slackUserAccessToken.safeParse(credentials.accessToken).success
      || !("subject" in credentials)) throw new GoogleWorkspaceOAuthError("consent_required");
    return credentials;
  }

  const bearer = (accessToken: string) => ({ Authorization: `Bearer ${accessToken}` });
  async function getIdentity(accessToken: string, signal: AbortSignal) {
    const response = await requestSlackConnectJson(fetcher, `${endpoint}auth.test`, { method: "POST",
      headers: bearer(accessToken) }, signal, responseCap);
    const parsed = authReply.safeParse(response);
    if (!parsed.success) {
      if (typeof response.error === "string" && revokedErrors.has(response.error)) throw new GoogleWorkspaceOAuthError("invalid_grant");
      throw new GoogleWorkspaceOAuthError();
    }
    return parsed.data;
  }

  return {
    authorize(state: string) {
      const url = new URL("https://slack.com/oauth/v2/authorize");
      url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, state,
        scope: "", user_scope: SLACK_CONNECT_SCOPES.join(",") }).toString();
      return url.href;
    },
    async exchange(code: string, _verifier?: string, caller?: AbortSignal) {
      const signal = slackConnectDeadline(caller);
      const response = await requestSlackConnectJson(fetcher, `${endpoint}oauth.v2.access`, { method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ code, redirect_uri: redirectUri, client_id: clientId, client_secret: clientSecret }),
      }, signal, responseCap);
      const parsed = tokenReply.safeParse(response);
      if (!parsed.success) throw new GoogleWorkspaceOAuthError("consent_required");
      const user = parsed.data.authed_user;
      const scopes = user.scope.split(",");
      if (!SLACK_CONNECT_SCOPES.every(scope => scopes.includes(scope))) throw new GoogleWorkspaceOAuthError("consent_required");
      const account = await getIdentity(user.access_token, signal);
      if (parsed.data.team.id !== account.team_id || user.id !== account.user_id) throw new GoogleWorkspaceOAuthError("consent_required");
      const subject = `${account.team_id}:${account.user_id}`;
      const displayName = `${account.user?.trim() || account.user_id} · ${account.team?.trim() || account.team_id}`.slice(0, 100);
      return { subject, email: null, displayName, credentials: { subject, clientId, accessToken: user.access_token, scopes: [...SLACK_CONNECT_SCOPES] } };
    },
    async refresh(stored: WorkspaceCredentials, caller?: AbortSignal) {
      const credentials = checkToken(stored);
      const account = await getIdentity(credentials.accessToken, slackConnectDeadline(caller));
      if (`${account.team_id}:${account.user_id}` !== credentials.subject) throw new GoogleWorkspaceOAuthError("invalid_grant");
      return credentials;
    },
    async revoke(stored: WorkspaceCredentials, caller?: AbortSignal) {
      const credentials = checkToken(stored);
      const response = await requestSlackConnectJson(fetcher, `${endpoint}auth.revoke`, {
        method: "GET", headers: bearer(credentials.accessToken),
      }, slackConnectDeadline(caller), responseCap);
      if (revokeReply.safeParse(response).success) return;
      // Slack also uses invalid_auth for an IP restriction, so it remains retryable.
      if (response.ok === false && typeof response.error === "string" && revokedErrors.has(response.error)) return;
      throw new GoogleWorkspaceOAuthError();
    },
  };
}
