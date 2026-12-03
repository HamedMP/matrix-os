import { createHash } from "node:crypto";
import { ASANA_CONNECT_CALLBACK_PATH } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { GoogleWorkspaceOAuthError, type WorkspaceCredentials } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import type { GoogleWorkspaceProvider } from "../google-workspace/runtime.js";
import { ASANA_CONNECT_SCOPES, ASANA_ORIGIN, asanaDeadline } from "./transport.js";

const responseCap = 64 * 1024;
const token = z.string().regex(/^[^\s\x00-\x1f\x7f]{1,16384}$/);
const account = z.object({ gid: z.string().regex(/^[1-9]\d{0,19}$/), name: z.string().max(512).optional(),
  email: z.email().max(254).nullish() });
const bearerType = z.string().regex(/^bearer$/i);
const exchangeReply = z.object({ access_token: token, refresh_token: token.optional(), token_type: bearerType,
  expires_in: z.number().int().min(1).max(86_400), data: account.optional(), scope: z.string().max(4096).optional() });
const introspectionReply = z.object({ active: z.literal(true), token_type: bearerType,
  client_id: z.union([z.string().regex(/^[1-9]\d{0,31}$/), z.number().int().positive()]), scope: z.string().max(4096) });
const providerError = z.object({ error: z.string().max(64) });

function hasConnectScopes(scope: string): boolean {
  const scopes = scope.split(/\s+/);
  return ASANA_CONNECT_SCOPES.every(requested => scopes.includes(requested));
}

export function createAsanaConnectOAuth(options: {
  clientId: string; clientSecret: string; redirectUri: string; fetcher?: typeof fetch; now?: () => number;
}): GoogleWorkspaceProvider["oauth"] {
  const { clientId, clientSecret, redirectUri, fetcher = fetch, now = Date.now } = options;
  const callback = new URL(redirectUri);
  if (!/^[1-9]\d{0,31}$/.test(clientId) || !/^[^\s\x00-\x1f\x7f]{1,4096}$/.test(clientSecret)
    || callback.protocol !== "https:" || callback.pathname !== ASANA_CONNECT_CALLBACK_PATH
    || callback.username || callback.password || callback.hash || callback.search) throw new GoogleWorkspaceOAuthError();

  const client = { client_id: clientId, client_secret: clientSecret };
  const post = (path: "/-/oauth_token" | "/-/token_info" | "/-/oauth_revoke", form: Record<string, string>, signal: AbortSignal) =>
    withinIntegrationDeadline(() => fetcher(ASANA_ORIGIN + path, { method: "POST", redirect: "error", signal,
      headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form) }), signal);

  async function getTokens(form: Record<string, string>, signal: AbortSignal) {
    const response = await post("/-/oauth_token", { ...client, ...form }, signal);
    if (!response.ok) {
      if (response.status === 400) {
        const error = providerError.safeParse(await readGoogleWorkspaceJson(response, responseCap, signal));
        if (error.success && error.data.error === "invalid_grant") throw new GoogleWorkspaceOAuthError("invalid_grant");
      } else {
        discardGoogleWorkspaceBody(response.body);
      }
      throw new GoogleWorkspaceOAuthError();
    }
    const parsed = exchangeReply.safeParse(await readGoogleWorkspaceJson(response, responseCap, signal));
    if (!parsed.success) throw new GoogleWorkspaceOAuthError();
    if (parsed.data.scope !== undefined && !hasConnectScopes(parsed.data.scope)) throw new GoogleWorkspaceOAuthError("invalid_grant");
    return parsed.data;
  }

  function requireBoundRefresh(credential: WorkspaceCredentials) {
    if (!("refreshToken" in credential) || !credential.subject || credential.clientId !== clientId) {
      throw new GoogleWorkspaceOAuthError("consent_required");
    }
    return credential;
  }

  return {
    authorize(state, verifier) {
      const url = new URL("/-/oauth_authorize", ASANA_ORIGIN);
      url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: "code",
        state, scope: ASANA_CONNECT_SCOPES.join(" "), code_challenge_method: "S256",
        code_challenge: createHash("sha256").update(verifier).digest("base64url") }).toString();
      return url.href;
    },
    async exchange(code, verifier, caller) {
      const signal = asanaDeadline(caller);
      const result = await getTokens({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirectUri }, signal);
      if (!result.data || !result.refresh_token) throw new GoogleWorkspaceOAuthError("consent_required");

      // Asana's documented code exchange omits scope. Introspect the issued token before storing it.
      const response = await post("/-/token_info", { token: result.access_token }, signal);
      if (!response.ok) {
        discardGoogleWorkspaceBody(response.body);
        throw new GoogleWorkspaceOAuthError();
      }
      const info = introspectionReply.safeParse(await readGoogleWorkspaceJson(response, responseCap, signal));
      if (!info.success || String(info.data.client_id) !== clientId || !hasConnectScopes(info.data.scope)) {
        throw new GoogleWorkspaceOAuthError("consent_required");
      }
      const subject = result.data.gid;
      return { subject, email: result.data.email?.toLowerCase() ?? null, displayName: result.data.name?.trim().slice(0, 100),
        credentials: { clientId, subject, accessToken: result.access_token, refreshToken: result.refresh_token,
          expiresAt: now() + result.expires_in * 1000, scopes: [...ASANA_CONNECT_SCOPES] } };
    },
    async refresh(stored, caller) {
      const credential = requireBoundRefresh(stored);
      const result = await getTokens({ grant_type: "refresh_token", refresh_token: credential.refreshToken,
        redirect_uri: redirectUri }, asanaDeadline(caller));
      if (result.data && result.data.gid !== credential.subject) throw new GoogleWorkspaceOAuthError("invalid_grant");
      return { ...credential, accessToken: result.access_token, refreshToken: result.refresh_token ?? credential.refreshToken,
        expiresAt: now() + result.expires_in * 1000 };
    },
    async revoke(stored, caller) {
      const credential = requireBoundRefresh(stored);
      const response = await post("/-/oauth_revoke", { ...client, token: credential.refreshToken }, asanaDeadline(caller));
      discardGoogleWorkspaceBody(response.body);
      if (response.status !== 200) throw new GoogleWorkspaceOAuthError();
    },
  };
}
