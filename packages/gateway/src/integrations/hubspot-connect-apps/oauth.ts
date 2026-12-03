import { HUBSPOT_CONNECT_CALLBACK_PATH } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { GoogleWorkspaceOAuthError, type WorkspaceCredentials } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import type { GoogleWorkspaceCredential } from "../google-workspace/types.js";

export const HUBSPOT_CONNECT_SCOPES = [
  "crm.objects.contacts.read", "crm.objects.contacts.write",
  "crm.objects.companies.read", "crm.objects.companies.write",
  "crm.objects.deals.read", "crm.objects.deals.write",
] as const;
export const HUBSPOT_EMAIL_ACTIVITY_SCOPE = "crm.objects.emails.read";

const oauthOrigin = "https://api.hubapi.com";
const tokenPath = "/oauth/2026-09/token";
const responseCap = 64 * 1024;
const tokenString = z.string().min(1).max(16_384).regex(/^[^\s\x00-\x1f\x7f]+$/);
const scopeList = z.array(z.string().max(256)).max(100);
const hubspotId = z.number().int().positive();
const tokenReply = z.object({ access_token: tokenString, refresh_token: tokenString.optional(),
  token_type: z.string().regex(/^bearer$/i), expires_in: z.number().int().min(1).max(3600), hub_id: hubspotId, scopes: scopeList });
const metadataReply = z.object({ active: z.literal(true), client_id: z.uuid(), hub_id: hubspotId, user_id: hubspotId,
  user: z.email().max(254).optional(), token_use: z.literal("access_token"), scopes: scopeList,
  signed_access_token: z.object({ hubId: hubspotId, userId: hubspotId, isUserLevel: z.literal(true) }) });
const revokedReply = z.object({ active: z.literal(false) });
const oauthError = z.object({ error: z.string().max(64) });
const subjectSchema = z.string().regex(/^portal:[1-9]\d{0,15}:user:[1-9]\d{0,15}$/);

function requestSignal(caller?: AbortSignal) {
  const deadline = AbortSignal.timeout(10_000);
  return caller ? AbortSignal.any([caller, deadline]) : deadline;
}

export function isHubSpotGrant(credential: GoogleWorkspaceCredential, clientId: string): credential is GoogleWorkspaceCredential & { subject: string } {
  return credential.clientId === clientId && subjectSchema.safeParse(credential.subject).success;
}

function hubspotCredential(credential: WorkspaceCredentials, clientId: string) {
  if (!("refreshToken" in credential) || !isHubSpotGrant(credential, clientId)) throw new GoogleWorkspaceOAuthError("consent_required");
  return { ...credential, subject: credential.subject };
}

export function createHubSpotConnectOAuth(options: {
  clientId: string; clientSecret: string; redirectUri: string; fetcher?: typeof fetch; now?: () => number;
}) {
  const { clientId, clientSecret, redirectUri, fetcher = fetch, now = Date.now } = options;
  const callback = new URL(redirectUri);
  if (!z.uuid().safeParse(clientId).success || !tokenString.max(4096).safeParse(clientSecret).success
    || callback.protocol !== "https:" || callback.pathname !== HUBSPOT_CONNECT_CALLBACK_PATH
    || callback.username || callback.password || callback.hash || callback.search) throw new GoogleWorkspaceOAuthError();

  function tokenRequest(path: string, values: Record<string, string>, signal: AbortSignal) {
    return withinIntegrationDeadline(() => fetcher(oauthOrigin + path, { method: "POST", redirect: "error", signal,
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ ...values, client_id: clientId, client_secret: clientSecret }),
    }), signal);
  }

  async function exchangeToken(params: Record<string, string>, signal: AbortSignal, previous?: ReturnType<typeof hubspotCredential>) {
    const response = await tokenRequest(tokenPath, params, signal);
    if (!response.ok) {
      if (response.status === 400) {
        const error = oauthError.safeParse(await readGoogleWorkspaceJson(response, 8192, signal));
        if (error.success && error.data.error === "invalid_grant") throw new GoogleWorkspaceOAuthError("invalid_grant");
      } else {
        discardGoogleWorkspaceBody(response.body);
      }
      throw new GoogleWorkspaceOAuthError();
    }
    const token = tokenReply.safeParse(await readGoogleWorkspaceJson(response, responseCap, signal));
    if (!token.success) throw new GoogleWorkspaceOAuthError();
    const expiresAt = now() + token.data.expires_in * 1000;
    const { access_token: accessToken, refresh_token, hub_id: portal } = token.data;
    const refreshToken = refresh_token ?? previous?.refreshToken;
    if (!refreshToken || !HUBSPOT_CONNECT_SCOPES.every(scope => token.data.scopes.includes(scope))) {
      throw new GoogleWorkspaceOAuthError("consent_required");
    }
    const metadata = await tokenRequest(tokenPath + "/introspect", { token: accessToken, token_type_hint: "access_token" }, signal);
    if (!metadata.ok) {
      discardGoogleWorkspaceBody(metadata.body);
      throw new GoogleWorkspaceOAuthError();
    }
    const account = metadataReply.safeParse(await readGoogleWorkspaceJson(metadata, responseCap, signal));
    if (!account.success || account.data.client_id !== clientId || account.data.hub_id !== portal
      || account.data.signed_access_token.hubId !== portal || account.data.signed_access_token.userId !== account.data.user_id
      || !HUBSPOT_CONNECT_SCOPES.every(scope => account.data.scopes.includes(scope))) {
      throw new GoogleWorkspaceOAuthError("consent_required");
    }
    const subject = `portal:${portal}:user:${account.data.user_id}`;
    if (previous && subject !== previous.subject) throw new GoogleWorkspaceOAuthError("consent_required");
    const scopes: string[] = [...HUBSPOT_CONNECT_SCOPES];
    if (token.data.scopes.includes(HUBSPOT_EMAIL_ACTIVITY_SCOPE) && account.data.scopes.includes(HUBSPOT_EMAIL_ACTIVITY_SCOPE)) {
      scopes.push(HUBSPOT_EMAIL_ACTIVITY_SCOPE);
    }
    return { subject, email: account.data.user?.toLowerCase() ?? null, displayName: `HubSpot #${portal}`,
      credentials: { clientId, accessToken, refreshToken, subject, expiresAt, scopes } };
  }

  return {
    authorize(state: string) {
      const url = new URL("https://app.hubspot.com/oauth/authorize");
      url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri,
        state, scope: HUBSPOT_CONNECT_SCOPES.join(" "), optional_scope: HUBSPOT_EMAIL_ACTIVITY_SCOPE }).toString();
      return url.href;
    },
    exchange(code: string, _verifier: string, caller?: AbortSignal) {
      return exchangeToken({ grant_type: "authorization_code", code, redirect_uri: redirectUri }, requestSignal(caller));
    },
    async refresh(previous: WorkspaceCredentials, caller?: AbortSignal) {
      const credential = hubspotCredential(previous, clientId);
      const result = await exchangeToken({ grant_type: "refresh_token", refresh_token: credential.refreshToken }, requestSignal(caller), credential);
      return result.credentials;
    },
    async revoke(previous: WorkspaceCredentials, caller?: AbortSignal) {
      const credential = hubspotCredential(previous, clientId);
      const signal = requestSignal(caller);
      const values = { token: credential.refreshToken, token_type_hint: "refresh_token" };
      const response = await tokenRequest(tokenPath + "/revoke", values, signal);
      discardGoogleWorkspaceBody(response.body);
      if (response.ok) return;
      if (response.status === 400 || response.status === 401) {
        const introspection = await tokenRequest(tokenPath + "/introspect", values, signal);
        if (introspection.ok) {
          if (revokedReply.safeParse(await readGoogleWorkspaceJson(introspection, responseCap, signal)).success) return;
        } else {
          discardGoogleWorkspaceBody(introspection.body);
        }
      }
      throw new GoogleWorkspaceOAuthError();
    },
  };
}
