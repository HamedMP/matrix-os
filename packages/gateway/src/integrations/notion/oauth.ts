import { NOTION_CALLBACK_PATH } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import {
  GoogleWorkspaceOAuthError, NotionWorkspaceCredentialsSchema, type WorkspaceCredentials,
} from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";

const tokenEndpoint = "https://api.notion.com/v1/oauth/token";
const revokeEndpoint = "https://api.notion.com/v1/oauth/revoke";
const responseBytes = 64 * 1024;
const token = z.string().regex(/^[^\s\x00-\x1f\x7f]+$/).max(16_384);
const tokenReply = z.object({
  access_token: token,
  refresh_token: token,
  token_type: z.literal("bearer"),
  workspace_id: z.uuid(),
  workspace_name: z.string().trim().max(512).nullish(),
  bot_id: z.uuid(),
  owner: z.object({ type: z.literal("user"), user: z.object({
    id: z.uuid(),
    person: z.object({ email: z.email().max(254).nullish() }).nullish(),
  }) }),
});
const invalidGrant = z.object({ code: z.literal("invalid_grant") });
const revoked = z.object({ request_id: z.uuid() });

export function createNotionOAuth(options: {
  clientId: string; clientSecret: string; redirectUri: string; fetcher?: typeof fetch;
}) {
  const { clientId, clientSecret, redirectUri, fetcher = fetch } = options;
  const callback = new URL(redirectUri);
  if (!z.uuid().safeParse(clientId).success || !token.max(4096).safeParse(clientSecret).success
    || callback.protocol !== "https:" || callback.pathname !== NOTION_CALLBACK_PATH
    || callback.username || callback.password || callback.hash || callback.search) throw new GoogleWorkspaceOAuthError();

  const headers = {
    Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
    "Content-Type": "application/json",
    "Notion-Version": "2026-03-11",
  };

  function deadline(caller?: AbortSignal) {
    const timeout = AbortSignal.timeout(10_000);
    return caller ? AbortSignal.any([caller, timeout]) : timeout;
  }
  function post(url: string, data: Record<string, string>, signal: AbortSignal) {
    return withinIntegrationDeadline(() => fetcher(url, { method: "POST", redirect: "error", headers,
      body: JSON.stringify(data), signal }), signal);
  }
  async function exchangeToken(params: Record<string, string>, signal: AbortSignal) {
    const response = await post(tokenEndpoint, params, signal);
    if (!response.ok) {
      if (response.status === 400) {
        const error = invalidGrant.safeParse(await readGoogleWorkspaceJson(response, responseBytes, signal));
        if (error.success) throw new GoogleWorkspaceOAuthError("invalid_grant");
      } else {
        discardGoogleWorkspaceBody(response.body);
      }
      throw new GoogleWorkspaceOAuthError();
    }
    const result = tokenReply.safeParse(await readGoogleWorkspaceJson(response, responseBytes, signal));
    if (!result.success) throw new GoogleWorkspaceOAuthError("consent_required");
    const account = result.data;
    const subject = `${account.workspace_id.toLowerCase()}:${account.owner.user.id.toLowerCase()}`;
    return {
      subject, email: account.owner.user.person?.email?.toLowerCase() ?? null,
      displayName: account.workspace_name?.slice(0, 100) || `Workspace ${account.workspace_id.slice(0, 8)}`,
      credentials: NotionWorkspaceCredentialsSchema.parse({
        provider: "notion", clientId, subject, botId: account.bot_id.toLowerCase(),
        accessToken: account.access_token, refreshToken: account.refresh_token, scopes: [],
      }),
    };
  }
  function ownCredential(credential: WorkspaceCredentials) {
    const parsed = NotionWorkspaceCredentialsSchema.safeParse(credential);
    if (!parsed.success || parsed.data.clientId !== clientId) throw new GoogleWorkspaceOAuthError("consent_required");
    return parsed.data;
  }

  return {
    authorize(state: string) {
      const url = new URL("https://api.notion.com/v1/oauth/authorize");
      url.search = new URLSearchParams({ owner: "user", response_type: "code", client_id: clientId, redirect_uri: redirectUri, state }).toString();
      return url.href;
    },
    exchange(code: string, _verifier: string, caller?: AbortSignal) {
      return exchangeToken({ grant_type: "authorization_code", code, redirect_uri: redirectUri }, deadline(caller));
    },
    async refresh(previous: WorkspaceCredentials, caller?: AbortSignal) {
      const credential = ownCredential(previous);
      const refreshed = await exchangeToken({ grant_type: "refresh_token", refresh_token: credential.refreshToken }, deadline(caller));
      if (refreshed.subject !== credential.subject || refreshed.credentials.botId !== credential.botId) throw new GoogleWorkspaceOAuthError();
      return refreshed.credentials;
    },
    async revoke(previous: WorkspaceCredentials, caller?: AbortSignal) {
      const credential = ownCredential(previous);
      const signal = deadline(caller);
      const response = await post(revokeEndpoint, { token: credential.accessToken }, signal);
      if (!response.ok) {
        discardGoogleWorkspaceBody(response.body);
        throw new GoogleWorkspaceOAuthError();
      }
      if (!revoked.safeParse(await readGoogleWorkspaceJson(response, responseBytes, signal)).success) throw new GoogleWorkspaceOAuthError();
    },
  };
}
