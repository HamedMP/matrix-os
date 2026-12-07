import { INTERCOM_CONNECT_CALLBACK_PATH } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { GoogleWorkspaceOAuthError, type WorkspaceCredentials } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import { intercomRegionFor, intercomRegions, IntercomRegionSchema, IntercomWorkspaceIdSchema } from "./regions.js";

export const INTERCOM_API_VERSION = "2.14";
export const INTERCOM_CONTACTS_READ = "read_users";
export const INTERCOM_CONTACTS_WRITE = "write_users";
export const INTERCOM_CONVERSATIONS_READ = "read_conversations";
const tokenEndpoint = "https://api.intercom.io/auth/eagle/token";
const enabledScopes = [INTERCOM_CONTACTS_READ, INTERCOM_CONTACTS_WRITE, INTERCOM_CONVERSATIONS_READ, "read_single_admin"];
const secretSchema = z.string().min(1).max(4096).regex(/^[^\s\x00-\x1f\x7f]+$/);
const clientIdSchema = z.string().max(512).regex(/^[A-Za-z0-9_-]+$/);
const tokenValue = z.string().min(1).max(16384).regex(/^[^\s\x00-\x1f\x7f]+$/);
const tokenSchema = z.object({ token_type: z.string().regex(/^bearer$/i), access_token: tokenValue,
  token: tokenValue.optional() }).refine(token => token.token === undefined || token.token === token.access_token);
const adminSchema = z.object({ type: z.literal("admin"), id: z.string().regex(/^\d{1,32}$/),
  email: z.email().max(254).nullish(), email_verified: z.boolean().nullish(), app: z.object({ type: z.literal("app"),
    id_code: IntercomWorkspaceIdSchema, name: z.string().trim().min(1).max(100).optional(), region: IntercomRegionSchema }) });

export function intercomDeadline(callerSignal?: AbortSignal) {
  const deadline = AbortSignal.timeout(10_000);
  return callerSignal ? AbortSignal.any([callerSignal, deadline]) : deadline;
}

export const intercomHeaders = (accessToken: string) => ({
  Authorization: `Bearer ${accessToken}`, Accept: "application/json", "Intercom-Version": INTERCOM_API_VERSION,
});

export function createIntercomConnectOAuth(options: {
  clientId: string; clientSecret: string; redirectUri: string; fetcher?: typeof fetch;
}) {
  const { clientId, clientSecret, redirectUri, fetcher = fetch } = options;
  const callback = new URL(redirectUri);
  if (!clientIdSchema.safeParse(clientId).success || !secretSchema.safeParse(clientSecret).success
    || callback.protocol !== "https:" || callback.pathname !== INTERCOM_CONNECT_CALLBACK_PATH
    || callback.username || callback.password || callback.hash || callback.search) throw new GoogleWorkspaceOAuthError();

  function selectedRegion(value: string | undefined) {
    const parsed = IntercomRegionSchema.safeParse(value);
    if (!parsed.success) throw new GoogleWorkspaceOAuthError("consent_required");
    return parsed.data;
  }

  async function identity(region: keyof typeof intercomRegions, accessToken: string, signal: AbortSignal) {
    const response = await withinIntegrationDeadline(() => fetcher(intercomRegions[region].apiOrigin + "/me", {
      method: "GET", redirect: "error", signal, headers: intercomHeaders(accessToken),
    }), signal);
    if (!response.ok) {
      discardGoogleWorkspaceBody(response.body);
      throw new GoogleWorkspaceOAuthError(response.status === 401 ? "invalid_grant" : "unavailable");
    }
    const admin = adminSchema.safeParse(await readGoogleWorkspaceJson(response, 64 * 1024, signal));
    if (!admin.success) throw new GoogleWorkspaceOAuthError("consent_required");
    const { app, email, email_verified } = admin.data;
    return { subject: `${app.region}:${app.id_code}`, email: email_verified && email ? email.toLowerCase() : null, displayName: app.name, region: app.region };
  }

  function credentialRegion(credential: WorkspaceCredentials) {
    const region = intercomRegionFor(credential.subject);
    if (!region || credential.clientId !== clientId || "expiresAt" in credential) throw new GoogleWorkspaceOAuthError("consent_required");
    return region;
  }

  return {
    authorize(state: string, _verifier: string, selection?: string) {
      const region = selectedRegion(selection);
      const url = new URL("/oauth", intercomRegions[region].consentOrigin);
      url.search = new URLSearchParams({ client_id: clientId, state, redirect_uri: redirectUri }).toString();
      return url.href;
    },
    async exchange(code: string, _verifier: string, callerSignal?: AbortSignal, selection?: string) {
      const region = selectedRegion(selection);
      const signal = intercomDeadline(callerSignal);
      // The OAuth code exchange has a single documented endpoint. Bearer requests use the workspace region.
      const response = await withinIntegrationDeadline(() => fetcher(tokenEndpoint, {
        method: "POST", redirect: "error", signal,
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret }),
      }), signal);
      if (!response.ok) {
        discardGoogleWorkspaceBody(response.body);
        throw new GoogleWorkspaceOAuthError(response.status === 401 ? "consent_required" : "unavailable");
      }
      const token = tokenSchema.safeParse(await readGoogleWorkspaceJson(response, 64 * 1024, signal));
      if (!token.success) throw new GoogleWorkspaceOAuthError();
      const accessToken = token.data.access_token;
      const workspace = await identity(region, accessToken, signal);
      if (workspace.region !== region) throw new GoogleWorkspaceOAuthError("consent_required");
      const { subject, email, displayName } = workspace;
      return { subject, email, displayName, credentials: { clientId, accessToken, subject, scopes: [...enabledScopes] } };
    },
    async refresh(credential: WorkspaceCredentials, callerSignal?: AbortSignal) {
      const region = credentialRegion(credential);
      const workspace = await identity(region, credential.accessToken, intercomDeadline(callerSignal));
      if (workspace.subject !== credential.subject) throw new GoogleWorkspaceOAuthError("invalid_grant");
      return credential;
    },
    async revoke(credential: WorkspaceCredentials, callerSignal?: AbortSignal) {
      const region = credentialRegion(credential);
      const signal = intercomDeadline(callerSignal);
      try {
        const workspace = await identity(region, credential.accessToken, signal);
        if (workspace.subject !== credential.subject) throw new GoogleWorkspaceOAuthError("consent_required");
      } catch (error: unknown) {
        if (error instanceof GoogleWorkspaceOAuthError && error.code === "invalid_grant") return;
        throw error;
      }
      const response = await withinIntegrationDeadline(() => fetcher(intercomRegions[region].apiOrigin + "/auth/uninstall", {
        method: "POST", redirect: "error", signal, headers: intercomHeaders(credential.accessToken),
      }), signal);
      discardGoogleWorkspaceBody(response.body);
      if (!response.ok && response.status !== 401) throw new GoogleWorkspaceOAuthError();
    },
  };
}
