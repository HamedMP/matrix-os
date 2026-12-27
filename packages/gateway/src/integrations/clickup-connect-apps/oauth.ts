import { CLICKUP_CONNECT_CALLBACK_PATH } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { GoogleWorkspaceOAuthError, type WorkspaceCredentials } from "../google-workspace/oauth.js";
import { readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import { CLICKUP_API_ORIGIN, requireClickUpSuccess } from "./http.js";

const authorizeEndpoint = "https://app.clickup.com/api";
const tokenEndpoint = CLICKUP_API_ORIGIN + "/api/v2/oauth/token";
const accountEndpoint = CLICKUP_API_ORIGIN + "/api/v2/user";
const boundedOpaque = z.string().min(1).regex(/^[^\s\x00-\x1f\x7f]+$/);
const accessTokenReply = z.object({ access_token: boundedOpaque.max(16_384) });
const authorizedUserReply = z.object({ user: z.object({
  id: z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d{0,19}$/)]),
  email: z.email().max(254).nullish(),
  username: z.string().trim().min(1).max(100).regex(/^[^\x00-\x1f\x7f]+$/).optional(),
}) });

export function createClickUpConnectOAuth(options: {
  clientId: string; clientSecret: string; redirectUri: string; fetcher?: typeof fetch;
}) {
  const { clientId, clientSecret, redirectUri, fetcher = fetch } = options;
  const callback = new URL(redirectUri);
  if (!boundedOpaque.max(512).safeParse(clientId).success || !boundedOpaque.max(4096).safeParse(clientSecret).success
    || callback.protocol !== "https:" || callback.pathname !== CLICKUP_CONNECT_CALLBACK_PATH
    || callback.username || callback.password || callback.hash || callback.search) throw new GoogleWorkspaceOAuthError();

  const deadline = (callerSignal?: AbortSignal) => {
    const timeout = AbortSignal.timeout(10_000);
    return callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
  };

  async function authorizedUser(accessToken: string, signal: AbortSignal) {
    const response = await withinIntegrationDeadline(() => fetcher(accountEndpoint, { method: "GET", signal, redirect: "error",
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
    }), signal);
    await requireClickUpSuccess(response, signal);
    const account = authorizedUserReply.safeParse(await readGoogleWorkspaceJson(response, 64 * 1024, signal));
    if (!account.success) throw new GoogleWorkspaceOAuthError("consent_required");
    const { user } = account.data;
    return { subject: `clickup:${user.id}`, email: user.email?.toLowerCase() ?? null, displayName: user.username };
  }

  return {
    authorize(state: string) {
      const url = new URL(authorizeEndpoint);
      url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, state }).toString();
      return url.href;
    },
    async exchange(code: string, _verifier: string, callerSignal?: AbortSignal) {
      const signal = deadline(callerSignal);
      const response = await withinIntegrationDeadline(() => fetcher(tokenEndpoint, {
        method: "POST", redirect: "error", signal,
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code }),
      }), signal);
      await requireClickUpSuccess(response, signal);
      const reply = accessTokenReply.safeParse(await readGoogleWorkspaceJson(response, 64 * 1024, signal));
      if (!reply.success) throw new GoogleWorkspaceOAuthError("consent_required");
      const accessToken = reply.data.access_token;
      const identity = await authorizedUser(accessToken, signal);
      return { ...identity, credentials: { clientId, accessToken, subject: identity.subject, scopes: [] } };
    },
    async refresh(previous: WorkspaceCredentials, callerSignal?: AbortSignal): Promise<WorkspaceCredentials> {
      // ClickUp currently issues non-expiring OAuth access tokens. Verify the
      // account on explicit refresh instead of exchanging a nonexistent refresh token.
      if ("refreshToken" in previous || !previous.subject?.startsWith("clickup:") || previous.clientId !== clientId) {
        throw new GoogleWorkspaceOAuthError("invalid_grant");
      }
      const account = await authorizedUser(previous.accessToken, deadline(callerSignal));
      if (account.subject !== previous.subject) throw new GoogleWorkspaceOAuthError("invalid_grant");
      return previous;
    },
  };
}
