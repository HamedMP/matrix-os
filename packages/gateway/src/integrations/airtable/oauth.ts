import { createHash, randomUUID } from "node:crypto";
import { AIRTABLE_CALLBACK_PATH } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { AirtableWorkspaceCredentialsSchema, GoogleWorkspaceOAuthError, type WorkspaceCredentials } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";

const tokenEndpoint = "https://airtable.com/oauth2/v1/token";
const identityEndpoint = "https://api.airtable.com/v0/meta/whoami";
const responseBytes = 64 * 1024;
const opaqueToken = z.string().min(1).max(16_384).regex(/^[^\s\x00-\x1f\x7f]+$/);
const scopes = ["schema.bases:read", "data.records:read", "data.records:write", "user.email:read"] as const;
const tokenReply = z.object({
  access_token: opaqueToken,
  refresh_token: opaqueToken,
  token_type: z.string().regex(/^bearer ?$/i),
  expires_in: z.number().int().min(1).max(604_800),
  scope: z.string().max(4096),
});
const identityReply = z.object({
  id: z.string().regex(/^usr[A-Za-z0-9]{1,125}$/),
  email: z.email().max(254).optional(),
  scopes: z.array(z.string().max(128)).max(32).optional(),
});

export function createAirtableOAuth(options: {
  clientId: string; clientSecret: string; redirectUri: string; fetcher?: typeof fetch;
}) {
  const { clientId, clientSecret, redirectUri, fetcher = fetch } = options;
  const callback = new URL(redirectUri);
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(clientId) || !opaqueToken.max(4096).safeParse(clientSecret).success
    || callback.protocol !== "https:" || callback.pathname !== AIRTABLE_CALLBACK_PATH
    || callback.username || callback.password || callback.hash || callback.search) throw new GoogleWorkspaceOAuthError();

  const headers = {
    Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64url")}`,
    "Content-Type": "application/x-www-form-urlencoded",
  };
  function deadline(caller?: AbortSignal) {
    const timeout = AbortSignal.timeout(10_000);
    return caller ? AbortSignal.any([caller, timeout]) : timeout;
  }
  async function exchangeToken(params: Record<string, string>, signal: AbortSignal) {
    const response = await withinIntegrationDeadline(() => fetcher(tokenEndpoint, {
      method: "POST", redirect: "error", headers, body: new URLSearchParams(params), signal,
    }), signal);
    if (!response.ok) {
      discardGoogleWorkspaceBody(response.body);
      throw new GoogleWorkspaceOAuthError();
    }
    const token = tokenReply.safeParse(await readGoogleWorkspaceJson(response, responseBytes, signal));
    if (!token.success) throw new GoogleWorkspaceOAuthError("consent_required");
    const granted = token.data.scope.split(/\s+/);
    if (!scopes.every(scope => granted.includes(scope))) throw new GoogleWorkspaceOAuthError("consent_required");
    const { access_token: accessToken, refresh_token: refreshToken, expires_in: expiresIn } = token.data;
    const expiresAt = Date.now() + expiresIn * 1000;
    const identityResponse = await withinIntegrationDeadline(() => fetcher(identityEndpoint, {
      method: "GET", redirect: "error", headers: { Authorization: `Bearer ${accessToken}` }, signal,
    }), signal);
    if (!identityResponse.ok) {
      discardGoogleWorkspaceBody(identityResponse.body);
      throw new GoogleWorkspaceOAuthError();
    }
    const identity = identityReply.safeParse(await readGoogleWorkspaceJson(identityResponse, responseBytes, signal));
    if (!identity.success || (identity.data.scopes && !scopes.every(scope => identity.data.scopes?.includes(scope)))) {
      throw new GoogleWorkspaceOAuthError("consent_required");
    }
    return { identity: identity.data, accessToken, refreshToken, expiresAt };
  }

  return {
    authorize(state: string, verifier: string) {
      const url = new URL("https://airtable.com/oauth2/v1/authorize");
      url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: "code",
        state, scope: scopes.join(" "), code_challenge_method: "S256",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      }).toString();
      return url.href;
    },
    async exchange(code: string, verifier: string, caller?: AbortSignal) {
      const { identity, ...token } = await exchangeToken({
        grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier,
      }, deadline(caller));
      // Airtable issues separate authorizations for the same user and permits them to cover different bases.
      const subject = `${identity.id}:${randomUUID()}`;
      return { subject, email: identity.email?.toLowerCase() ?? null, displayName: identity.email ?? "Airtable",
        credentials: AirtableWorkspaceCredentialsSchema.parse({ ...token, provider: "airtable", clientId, subject, scopes }) };
    },
    async refresh(previous: WorkspaceCredentials, caller?: AbortSignal) {
      const prior = AirtableWorkspaceCredentialsSchema.safeParse(previous);
      if (!prior.success || prior.data.clientId !== clientId) throw new GoogleWorkspaceOAuthError("consent_required");
      try {
        const { identity, ...token } = await exchangeToken({
          grant_type: "refresh_token", refresh_token: prior.data.refreshToken,
        }, deadline(caller));
        if (identity.id !== prior.data.subject.split(":", 1)[0]) throw new GoogleWorkspaceOAuthError("invalid_grant");
        return { ...prior.data, ...token };
      } catch (error: unknown) {
        // Rotation can have succeeded upstream even when its response was lost or identity could not be verified.
        console.warn("[airtable] OAuth refresh requires reconnect", error instanceof Error ? error.name : "UnknownError");
        throw new GoogleWorkspaceOAuthError("invalid_grant");
      }
    },
    // Airtable grants are revoked in its account settings. The shared store erases the selected local grant.
  };
}
