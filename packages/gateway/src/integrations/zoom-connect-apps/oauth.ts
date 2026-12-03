import { ZOOM_CONNECT_CALLBACK_PATH } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { GoogleWorkspaceOAuthError, type WorkspaceCredentials } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";

const oauthOrigin = "https://zoom.us";
export const ZOOM_API_ORIGIN = "https://api.zoom.us";
export const ZOOM_CONNECT_SCOPES = ["user:read:user", "meeting:read:list_meetings", "meeting:read:meeting", "meeting:write:meeting"] as const;
export const ZoomIdentifier = z.string().regex(/^[A-Za-z0-9_-]{1,60}$/);
export const zoomSubjectFor = (accountId: string, userId: string) => `zoom:${accountId}:${userId}`;
const zoomSubject = z.string().regex(/^zoom:[A-Za-z0-9_-]{1,60}:[A-Za-z0-9_-]{1,60}$/);
const credentialString = z.string().min(1).max(16_384).regex(/^[^\s\x00-\x1f\x7f]+$/);
const tokenReply = z.object({ access_token: credentialString, refresh_token: credentialString,
  token_type: z.string().regex(/^bearer$/i), expires_in: z.number().int().min(1).max(86_400), scope: z.string().max(4096).optional() });
const userReply = z.object({ id: ZoomIdentifier, account_id: ZoomIdentifier, email: z.email().max(254).optional(),
  display_name: z.string().trim().min(1).max(100).optional() });
const oauthError = z.object({ error: z.string().max(80) });
const responseCap = 64 * 1024;

export function createZoomConnectOAuth(options: {
  clientId: string; clientSecret: string; redirectUri: string; fetcher?: typeof fetch; now?: () => number;
}) {
  const { clientId, clientSecret, redirectUri, fetcher = fetch, now = Date.now } = options;
  const callback = new URL(redirectUri);
  if (!credentialString.max(512).safeParse(clientId).success || clientId.includes(":") || !credentialString.max(4096).safeParse(clientSecret).success
    || callback.protocol !== "https:" || callback.pathname !== ZOOM_CONNECT_CALLBACK_PATH
    || callback.username || callback.password || callback.hash || callback.search) throw new GoogleWorkspaceOAuthError();
  const credentials = `Basic ${Buffer.from(`${clientId}:${clientSecret}`, "utf8").toString("base64")}`;
  const deadline = (caller?: AbortSignal) => caller ? AbortSignal.any([caller, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000);

  function post(path: "/oauth/token" | "/oauth/revoke", data: Record<string, string>, signal: AbortSignal) {
    return withinIntegrationDeadline(() => fetcher(oauthOrigin + path, { method: "POST", signal, redirect: "error",
      headers: { Authorization: credentials, "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams(data),
    }), signal);
  }
  async function exchangeToken(data: Record<string, string>, signal: AbortSignal, priorScopes?: readonly string[]) {
    const response = await post("/oauth/token", data, signal);
    if (!response.ok) {
      if (response.status === 400 || response.status === 401) {
        const reason = oauthError.safeParse(await readGoogleWorkspaceJson(response, 8_192, signal));
        if (reason.success && reason.data.error === "invalid_grant") throw new GoogleWorkspaceOAuthError("invalid_grant");
      } else {
        discardGoogleWorkspaceBody(response.body);
      }
      throw new GoogleWorkspaceOAuthError();
    }
    const parsed = tokenReply.safeParse(await readGoogleWorkspaceJson(response, responseCap, signal));
    if (!parsed.success) throw new GoogleWorkspaceOAuthError();
    const token = parsed.data;
    const scopes = token.scope?.trim().split(/\s+/) ?? priorScopes ?? [];
    if (!ZOOM_CONNECT_SCOPES.every(scope => scopes.includes(scope)) || scopes.some(scope => /:(?:admin|master)$/.test(scope))) {
      throw new GoogleWorkspaceOAuthError("consent_required");
    }
    return { clientId, accessToken: token.access_token, refreshToken: token.refresh_token, expiresAt: now() + token.expires_in * 1000,
      scopes: [...ZOOM_CONNECT_SCOPES] };
  }
  async function identify(accessToken: string, signal: AbortSignal) {
    const response = await withinIntegrationDeadline(() => fetcher(ZOOM_API_ORIGIN + "/v2/users/me", { method: "GET", signal, redirect: "error",
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
    }), signal);
    if (!response.ok) {
      discardGoogleWorkspaceBody(response.body);
      throw new GoogleWorkspaceOAuthError();
    }
    const result = userReply.safeParse(await readGoogleWorkspaceJson(response, responseCap, signal));
    if (!result.success) throw new GoogleWorkspaceOAuthError();
    return { subject: zoomSubjectFor(result.data.account_id, result.data.id), email: result.data.email?.toLowerCase() ?? null, displayName: result.data.display_name };
  }
  async function refresh(previous: WorkspaceCredentials, caller?: AbortSignal) {
    if (!("refreshToken" in previous) || previous.clientId !== clientId || !previous.subject || !zoomSubject.safeParse(previous.subject).success) {
      throw new GoogleWorkspaceOAuthError("consent_required");
    }
    const signal = deadline(caller);
    try {
      const token = await exchangeToken({ grant_type: "refresh_token", refresh_token: previous.refreshToken }, signal, previous.scopes);
      const account = await identify(token.accessToken, signal);
      if (account.subject !== previous.subject) throw new GoogleWorkspaceOAuthError("invalid_grant");
      return { ...token, subject: previous.subject };
    } catch (error: unknown) {
      // A failed refresh may have rotated the pair upstream. Require reauthorization.
      console.warn("[zoom-connect] Rotated authorization could not be verified", error instanceof Error ? error.name : "UnknownError");
      throw new GoogleWorkspaceOAuthError("invalid_grant");
    }
  }
  async function revokeAccess(accessToken: string, signal: AbortSignal) {
    const response = await post("/oauth/revoke", { token: accessToken }, signal);
    discardGoogleWorkspaceBody(response.body);
    if (!response.ok && response.status !== 401) throw new GoogleWorkspaceOAuthError();
  }
  async function rotateForCleanup(previous: WorkspaceCredentials, signal: AbortSignal) {
    try {
      // Cleanup must establish provider rejection of the refresh grant. An
      // unverifiable identity after a successful exchange is a failure, not proof.
      if (!("refreshToken" in previous) || !previous.subject) throw new GoogleWorkspaceOAuthError();
      const token = await exchangeToken({ grant_type: "refresh_token", refresh_token: previous.refreshToken }, signal, previous.scopes);
      const account = await identify(token.accessToken, signal);
      if (account.subject !== previous.subject) throw new GoogleWorkspaceOAuthError();
      return { ...token, subject: previous.subject };
    } catch (error: unknown) {
      if (error instanceof GoogleWorkspaceOAuthError && error.code === "invalid_grant") return null;
      throw error;
    }
  }

  return {
    authorize(state: string) {
      const url = new URL(oauthOrigin + "/oauth/authorize");
      url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: "code", state }).toString();
      return url.href;
    },
    async exchange(code: string, _verifier: string, caller?: AbortSignal) {
      const signal = deadline(caller);
      const token = await exchangeToken({ grant_type: "authorization_code", code, redirect_uri: redirectUri }, signal);
      const account = await identify(token.accessToken, signal);
      return { ...account, credentials: { ...token, subject: account.subject } };
    },
    refresh,
    async revoke(previous: WorkspaceCredentials, caller?: AbortSignal,
      persistRotation?: (credential: WorkspaceCredentials) => Promise<void>) {
      if (!("refreshToken" in previous) || previous.clientId !== clientId || !zoomSubject.safeParse(previous.subject).success
        || !("expiresAt" in previous) || !persistRotation) {
        throw new GoogleWorkspaceOAuthError();
      }
      const signal = deadline(caller);
      if (previous.expiresAt > now()) await revokeAccess(previous.accessToken, signal);
      const rotated = await rotateForCleanup(previous, signal);
      if (!rotated) return;
      await persistRotation(rotated);
      await revokeAccess(rotated.accessToken, signal);
      const stillRefreshable = await rotateForCleanup(rotated, signal);
      if (!stillRefreshable) return;
      await persistRotation(stillRefreshable);
      throw new GoogleWorkspaceOAuthError();
    },
  };
}
