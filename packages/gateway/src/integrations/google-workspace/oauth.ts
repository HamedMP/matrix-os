import { createHash } from "node:crypto";
import { z } from "zod/v4";
import { IntercomSubjectSchema } from "../intercom-connect-apps/regions.js";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "./provider-response.js";

export const GOOGLE_WORKSPACE_AUTHORIZE = "/api/integrations/google-workspace/oauth/authorize";
export const GOOGLE_WORKSPACE_CALLBACK = "/api/integrations/google-workspace/oauth/callback";
const authorizeEndpoint = "https://accounts.google.com/o/oauth2/v2/auth";
const tokenEndpoint = "https://oauth2.googleapis.com/token";
const subjectEndpoint = "https://openidconnect.googleapis.com/v1/userinfo";
const revokeEndpoint = "https://oauth2.googleapis.com/revoke";
const responseCap = 64 * 1024;

const opaqueToken = z.string().min(1).max(16_384).regex(/^[^\s\x00-\x1f\x7f]+$/);
const clientIdSchema = z.string().max(512).regex(/^\d+-[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/);
const tokenSchema = z.object({ access_token: opaqueToken, refresh_token: opaqueToken.optional(),
  expires_in: z.number().int().min(1).max(604_800), token_type: z.string().regex(/^bearer$/i),
  scope: z.string().max(8192).optional() });
const accountSchema = z.object({ sub: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  email: z.email().max(254), email_verified: z.literal(true) });
const providerError = z.object({ error: z.string().max(64) });
const RefreshableWorkspaceCredentialsSchema = z.strictObject({ clientId: opaqueToken.max(512), accessToken: opaqueToken,
  refreshToken: opaqueToken, subject: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/).optional(),
  workspaceId: z.string().regex(/^\d{1,32}$/).nullable().optional(), expiresAt: z.number().int().positive(), scopes: z.array(z.string().max(256)).max(16) });
export type GoogleWorkspaceCredentials = z.infer<typeof RefreshableWorkspaceCredentialsSchema>;
export const NotionWorkspaceCredentialsSchema = z.strictObject({
  provider: z.literal("notion"),
  clientId: z.uuid(),
  accessToken: opaqueToken,
  refreshToken: opaqueToken,
  subject: z.string().regex(/^[0-9a-f-]{36}:[0-9a-f-]{36}$/),
  botId: z.uuid(),
  scopes: z.tuple([]),
});
const SlackWorkspaceCredentialsSchema = z.strictObject({
  clientId: opaqueToken.max(512), accessToken: opaqueToken, scopes: z.array(z.string().max(256)).max(16),
  subject: z.string().regex(/^T[A-Z0-9]{1,63}:[UW][A-Z0-9]{1,63}$/),
});
const ClickUpWorkspaceCredentialsSchema = SlackWorkspaceCredentialsSchema.extend({ subject: z.string().regex(/^clickup:[1-9]\d{0,19}$/) });
const IntercomWorkspaceCredentialsSchema = SlackWorkspaceCredentialsSchema.extend({ subject: IntercomSubjectSchema });
const GitHubWorkspaceCredentialsSchema = SlackWorkspaceCredentialsSchema.extend({
  subject: z.string().regex(/^[1-9][0-9]{0,15}$/),
});
const RotatingGitHubWorkspaceCredentialsSchema = GitHubWorkspaceCredentialsSchema.extend({
  refreshToken: opaqueToken, expiresAt: z.number().int().positive(), refreshExpiresAt: z.number().int().positive(),
});
export const GitHubConnectCredentialsSchema = z.union([GitHubWorkspaceCredentialsSchema, RotatingGitHubWorkspaceCredentialsSchema]);
export const AirtableWorkspaceCredentialsSchema = RefreshableWorkspaceCredentialsSchema.extend({
  provider: z.literal("airtable"),
  subject: z.string().regex(/^usr[A-Za-z0-9]{1,125}:[0-9a-f-]{36}$/),
});
export const WorkspaceCredentialsSchema = z.union([RefreshableWorkspaceCredentialsSchema, SlackWorkspaceCredentialsSchema,
  GitHubConnectCredentialsSchema, NotionWorkspaceCredentialsSchema, IntercomWorkspaceCredentialsSchema, AirtableWorkspaceCredentialsSchema, ClickUpWorkspaceCredentialsSchema]);
export type WorkspaceCredentials = z.infer<typeof WorkspaceCredentialsSchema>;

export class GoogleWorkspaceOAuthError extends Error {
  constructor(readonly code: "consent_required" | "invalid_grant" | "access_rejected" | "unavailable" = "unavailable") {
    super("Integration connection unavailable");
    this.name = "GoogleWorkspaceOAuthError";
  }
}

export function createGoogleWorkspaceOAuth(options: {
  clientId: string; clientSecret: string; redirectUri: string; scopes: readonly string[];
  fetcher?: typeof fetch; now?: () => number;
}) {
  const { clientId, clientSecret, redirectUri, scopes, fetcher = fetch, now = Date.now } = options;
  const callback = new URL(redirectUri);
  if (!clientIdSchema.safeParse(clientId).success || !opaqueToken.safeParse(clientSecret).success
    || callback.protocol !== "https:" || callback.pathname !== GOOGLE_WORKSPACE_CALLBACK
    || callback.username || callback.password || callback.hash || callback.search || !scopes.length || scopes.length > 16) {
    throw new GoogleWorkspaceOAuthError();
  }
  const deadline = (callerSignal?: AbortSignal) => {
    const timeout = AbortSignal.timeout(10_000);
    return callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
  };
  const post = (url: string, params: Record<string, string>, signal: AbortSignal) => withinIntegrationDeadline(() => fetcher(url, {
    method: "POST", redirect: "error", signal, headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  }), signal);

  async function token(params: Record<string, string>, previous?: GoogleWorkspaceCredentials, callerSignal?: AbortSignal) {
    const signal = deadline(callerSignal);
    const response = await post(tokenEndpoint, { ...params, client_id: clientId, client_secret: clientSecret }, signal);
    if (!response.ok) {
      if (response.status === 400) {
        const error = providerError.safeParse(await readGoogleWorkspaceJson(response, responseCap, signal));
        if (error.success && error.data.error === "invalid_grant") throw new GoogleWorkspaceOAuthError("invalid_grant");
      } else {
        discardGoogleWorkspaceBody(response.body);
      }
      throw new GoogleWorkspaceOAuthError();
    }
    const value = tokenSchema.safeParse(await readGoogleWorkspaceJson(response, responseCap, signal));
    if (!value.success) throw new GoogleWorkspaceOAuthError();
    const reported = value.data.scope?.split(/\s+/) ?? previous?.scopes ?? [];
    if (!scopes.every(scope => reported.includes(scope))) throw new GoogleWorkspaceOAuthError("consent_required");
    const refreshToken = value.data.refresh_token ?? previous?.refreshToken;
    if (!refreshToken) throw new GoogleWorkspaceOAuthError("consent_required");
    return { clientId, scopes: [...scopes], accessToken: value.data.access_token, refreshToken,
      expiresAt: now() + value.data.expires_in * 1000 };
  }

  return {
    authorize(state: string, verifier: string) {
      const url = new URL(authorizeEndpoint);
      url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: "code",
        state, access_type: "offline", prompt: "consent", scope: ["openid", "email", ...scopes].join(" "),
        code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url") }).toString();
      return url.href;
    },
    async exchange(code: string, verifier: string, callerSignal?: AbortSignal) {
      const signal = deadline(callerSignal);
      const credentials = await token({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirectUri }, undefined, signal);
      const response = await withinIntegrationDeadline(() => fetcher(subjectEndpoint, { method: "GET", redirect: "error", signal,
        headers: { Authorization: `Bearer ${credentials.accessToken}` } }), signal);
      if (!response.ok) {
        discardGoogleWorkspaceBody(response.body);
        throw new GoogleWorkspaceOAuthError();
      }
      const account = accountSchema.safeParse(await readGoogleWorkspaceJson(response, responseCap, signal));
      if (!account.success) throw new GoogleWorkspaceOAuthError("consent_required");
      return { subject: account.data.sub, email: account.data.email.toLowerCase(), credentials };
    },
    refresh(previous: WorkspaceCredentials, signal?: AbortSignal) {
      if (!("expiresAt" in previous) || previous.clientId !== clientId) throw new GoogleWorkspaceOAuthError("consent_required");
      return token({ grant_type: "refresh_token", refresh_token: previous.refreshToken }, previous, signal);
    },
    async revoke(credentials: WorkspaceCredentials, callerSignal?: AbortSignal) {
      if (!("expiresAt" in credentials)) throw new GoogleWorkspaceOAuthError("consent_required");
      const signal = deadline(callerSignal);
      const response = await post(revokeEndpoint, { token: credentials.refreshToken }, signal);
      if (response.status === 200) {
        discardGoogleWorkspaceBody(response.body);
        return;
      }
      if (response.status === 400) {
        const error = providerError.safeParse(await readGoogleWorkspaceJson(response, responseCap, signal));
        if (error.success && error.data.error === "invalid_token") return;
      } else {
        discardGoogleWorkspaceBody(response.body);
      }
      throw new GoogleWorkspaceOAuthError();
    },
  };
}

export type GoogleWorkspaceOAuth = ReturnType<typeof createGoogleWorkspaceOAuth>;
