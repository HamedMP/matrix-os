import { createHash } from "node:crypto";
import { ZENDESK_CONNECT_CALLBACK_PATH } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { GoogleWorkspaceOAuthError, type WorkspaceCredentials } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import { persistRevocationRotation } from "../google-workspace/revocation-rotation.js";
import { zendeskDeadline, zendeskRequest } from "./http.js";
import { ZendeskTenant, zendeskOrigin, zendeskTenantOf } from "./tenant.js";

export const ZENDESK_READ_SCOPE = "tickets:read";
export const ZENDESK_WRITE_SCOPE = "tickets:write";
const scopes = [ZENDESK_READ_SCOPE, ZENDESK_WRITE_SCOPE, "users:read"] as const;
const tokenString = z.string().min(1).max(16_384).regex(/^[^\s\x00-\x1f\x7f]+$/);
const tokenReply = z.object({
  access_token: tokenString,
  refresh_token: tokenString,
  expires_in: z.number().int().min(300).max(172_800),
  scope: z.string().max(4096),
  token_type: z.string().regex(/^bearer$/i),
});
const accountReply = z.object({
  user: z.object({ id: z.number().int().positive(), active: z.literal(true), suspended: z.literal(false),
    email: z.email().max(254).nullish(), verified: z.boolean().optional(), name: z.string().trim().min(1).max(100).optional() }),
}).transform(value => value.user);
const oauthError = z.object({ error: z.string().max(100) });
const responseCap = 64 * 1024;

export function createZendeskConnectOAuth(options: {
  clientId: string; clientSecret: string; redirectUri: string; now?: () => number;
}) {
  const { clientId, clientSecret, redirectUri, now = Date.now } = options;
  const callback = new URL(redirectUri);
  if (!tokenString.max(512).safeParse(clientId).success || !tokenString.max(4096).safeParse(clientSecret).success
    || callback.protocol !== "https:" || callback.pathname !== ZENDESK_CONNECT_CALLBACK_PATH
    || callback.username || callback.password || callback.hash || callback.search) throw new GoogleWorkspaceOAuthError();

  async function exchangeToken(tenant: string, params: Record<string, string>, signal: AbortSignal) {
    const response = await zendeskRequest(new URL("/oauth/tokens", zendeskOrigin(tenant)), {
      method: "POST", signal,
      body: JSON.stringify({ ...params, client_id: clientId, client_secret: clientSecret, expires_in: 1800 }),
    });
    if (!response.ok) {
      if (response.status === 400 || response.status === 401) {
        const error = oauthError.safeParse(await readGoogleWorkspaceJson(response, 8192, signal));
        if (error.success && error.data.error === "invalid_grant") throw new GoogleWorkspaceOAuthError("invalid_grant");
      } else {
        discardGoogleWorkspaceBody(response.body);
      }
      throw new GoogleWorkspaceOAuthError();
    }
    const token = tokenReply.safeParse(await readGoogleWorkspaceJson(response, responseCap, signal));
    if (!token.success || !scopes.every(scope => token.data.scope.trim().split(/\s+/).includes(scope))) {
      throw new GoogleWorkspaceOAuthError("consent_required");
    }
    return { clientId, accessToken: token.data.access_token, refreshToken: token.data.refresh_token,
      expiresAt: now() + token.data.expires_in * 1000, scopes: [...scopes] };
  }

  async function self(tenant: string, accessToken: string, signal: AbortSignal) {
    const response = await zendeskRequest(new URL("/api/v2/users/me.json", zendeskOrigin(tenant)), {
      method: "GET", signal, accessToken,
    });
    if (!response.ok) {
      discardGoogleWorkspaceBody(response.body);
      throw new GoogleWorkspaceOAuthError(response.status === 401 || response.status === 403 ? "consent_required" : "unavailable");
    }
    const account = accountReply.safeParse(await readGoogleWorkspaceJson(response, responseCap, signal));
    if (!account.success) throw new GoogleWorkspaceOAuthError("consent_required");
    return account.data;
  }

  function refresh(previous: WorkspaceCredentials, caller?: AbortSignal) {
    const tenant = zendeskTenantOf(previous.subject);
    if (!tenant || !("refreshToken" in previous) || previous.clientId !== clientId) {
      throw new GoogleWorkspaceOAuthError("consent_required");
    }
    // Zendesk rotates the pair for the same grant and user on the original tenant.
    // Persist the replacement immediately without another upstream request.
    return exchangeToken(tenant, { grant_type: "refresh_token", refresh_token: previous.refreshToken },
      zendeskDeadline(caller)).then(credential => ({ ...credential, subject: previous.subject }));
  }

  async function revokeCurrent(tenant: string, accessToken: string, signal: AbortSignal) {
    const response = await zendeskRequest(new URL("/api/v2/oauth/tokens/current.json", zendeskOrigin(tenant)), {
      method: "DELETE", signal, accessToken,
    });
    discardGoogleWorkspaceBody(response.body);
    if (response.status !== 204 && response.status !== 401) throw new GoogleWorkspaceOAuthError();
    return response.status === 204;
  }

  async function rotateForCleanup(previous: WorkspaceCredentials, signal: AbortSignal) {
    try {
      return await refresh(previous, signal);
    } catch (error: unknown) {
      if (error instanceof GoogleWorkspaceOAuthError && error.code === "invalid_grant") return null;
      throw error;
    }
  }

  return {
    authorize(state: string, verifier: string, tenant?: string) {
      const url = new URL("/oauth/authorizations/new", zendeskOrigin(ZendeskTenant.parse(tenant)));
      url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, state, response_type: "code",
        scope: scopes.join(" "), code_challenge_method: "S256",
        code_challenge: createHash("sha256").update(verifier).digest("base64url") }).toString();
      return url.href;
    },
    async exchange(code: string, verifier: string, caller?: AbortSignal, tenantInput?: string) {
      const tenant = ZendeskTenant.parse(tenantInput);
      const signal = zendeskDeadline(caller);
      const credentials = await exchangeToken(tenant, { grant_type: "authorization_code", code,
        redirect_uri: redirectUri, code_verifier: verifier }, signal);
      const account = await self(tenant, credentials.accessToken, signal);
      const subject = `${tenant}:${account.id}`;
      return { subject, email: account.verified ? account.email?.toLowerCase() ?? null : null,
        displayName: account.name && `${account.name.slice(0, 100 - tenant.length - 3)} (${tenant})`,
        credentials: { ...credentials, subject } };
    },
    refresh,
    async revoke(previous: WorkspaceCredentials, caller?: AbortSignal,
      persistRotation?: (credential: WorkspaceCredentials) => Promise<void>) {
      const tenant = zendeskTenantOf(previous.subject);
      if (!tenant || !("refreshToken" in previous) || previous.clientId !== clientId || !("expiresAt" in previous) || !persistRotation) {
        throw new GoogleWorkspaceOAuthError("consent_required");
      }
      const signal = zendeskDeadline(caller);
      const revoke = (accessToken: string) => revokeCurrent(tenant, accessToken, signal);
      const persist = (credential: WorkspaceCredentials) => persistRevocationRotation(
        credential, persistRotation, () => revokeCurrent(tenant, credential.accessToken, zendeskDeadline()),
      );
      const previousRevoked = previous.expiresAt > now() && await revoke(previous.accessToken);
      // The public revoke endpoint documents access token invalidation. Verify
      // the paired refresh token is unusable before removing Matrix's record.
      const rotated = await rotateForCleanup(previous, signal);
      if (!rotated && previousRevoked) return;
      if (!rotated) throw new GoogleWorkspaceOAuthError("unavailable");
      await persist(rotated);
      const rotatedRevoked = await revoke(rotated.accessToken);
      const stillRefreshable = await rotateForCleanup(rotated, signal);
      if (!stillRefreshable && rotatedRevoked) return;
      if (stillRefreshable) await persist(stillRefreshable);
      throw new GoogleWorkspaceOAuthError("unavailable");
    },
  };
}
