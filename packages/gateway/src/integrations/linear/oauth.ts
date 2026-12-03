import { createHash } from "node:crypto";
import { z } from "zod/v4";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { GoogleWorkspaceOAuthError, type GoogleWorkspaceCredentials, type WorkspaceCredentials } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import { LINEAR_CALLBACK_PATH } from "@matrix-os/contracts";
import { linearDeadline, requestLinearGraphql } from "./transport.js";

const scopes = ["read", "write"] as const;
const tokenEndpoint = "https://api.linear.app/oauth/token";
const revokeEndpoint = "https://api.linear.app/oauth/revoke";
const responseCap = 64 * 1024;
const opaque = z.string().min(1).max(16_384).regex(/^[^\s\x00-\x1f\x7f]+$/);
const identityId = z.string().min(1).max(128).regex(/^[\w-]+$/);
const identity = z.object({ viewer: z.object({ id: identityId, email: z.email().max(254) }),
  organization: z.object({ id: identityId }) });
const issuedPair = z.object({ access_token: opaque, refresh_token: opaque });
const tokenReply = z.object({
  access_token: opaque, refresh_token: opaque, expires_in: z.number().int().min(1).max(604_800),
  token_type: z.string().regex(/^bearer$/i),
  scope: z.union([z.string().max(8192), z.array(z.string().max(256)).max(32)]).optional(),
});
const providerError = z.object({ error: z.string().max(64) });

interface RotationCheckpoint {
  declined?(): void;
  canRetry?(): Promise<boolean>;
  issued(grant: GoogleWorkspaceCredentials): Promise<void>;
}

export function createLinearOAuth(options: {
  clientId: string; clientSecret: string; redirectUri: string; fetcher?: typeof fetch; now?: () => number;
}) {
  const { clientId, clientSecret, redirectUri, fetcher = fetch, now = Date.now } = options;
  const callback = new URL(redirectUri);
  if (!opaque.max(512).safeParse(clientId).success || !opaque.safeParse(clientSecret).success
    || callback.protocol !== "https:" || callback.pathname !== LINEAR_CALLBACK_PATH
    || callback.username || callback.password || callback.hash || callback.search) throw new GoogleWorkspaceOAuthError();

  const post = (url: string, fields: Record<string, string>, signal: AbortSignal) =>
    withinIntegrationDeadline(() => fetcher(url, { method: "POST", redirect: "error", signal,
      headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields) }), signal);

  async function getToken(fields: Record<string, string>, signal: AbortSignal, previous?: GoogleWorkspaceCredentials,
    remember?: (grant: GoogleWorkspaceCredentials) => Promise<void>, declined?: () => void) {
    const response = await post(tokenEndpoint, { ...fields, client_id: clientId, client_secret: clientSecret }, signal);
    if (!response.ok) {
      if (response.status === 400 || response.status === 401) {
        const error = providerError.safeParse(await readGoogleWorkspaceJson(response, responseCap, signal));
        if (error.success && error.data.error === "invalid_grant") {
          declined?.();
          throw new GoogleWorkspaceOAuthError("invalid_grant");
        }
        if (error.success && ["invalid_client", "unauthorized_client", "invalid_request",
          "unsupported_grant_type", "invalid_scope"].includes(error.data.error)) declined?.();
      } else {
        if (response.status === 429) declined?.();
        discardGoogleWorkspaceBody(response.body);
      }
      throw new GoogleWorkspaceOAuthError();
    }
    const body = await readGoogleWorkspaceJson(response, responseCap, signal);
    // Record the pair before validating the rest of the reply. A rotation can
    // invalidate the old grant even when scopes or expiry are unusable.
    if (remember) {
      const pair = issuedPair.safeParse(body);
      if (pair.success) await remember({ clientId, accessToken: pair.data.access_token,
        refreshToken: pair.data.refresh_token, expiresAt: 1, scopes: [] });
    }
    const value = tokenReply.safeParse(body);
    if (!value.success) throw new GoogleWorkspaceOAuthError();
    const reported = typeof value.data.scope === "string" ? value.data.scope.split(/[\s,]+/) : value.data.scope ?? previous?.scopes ?? [];
    const granted = scopes.filter(scope => reported.includes(scope) && (!previous || previous.scopes.includes(scope)));
    if (!granted.includes("read") || (!previous && !granted.includes("write"))) throw new GoogleWorkspaceOAuthError("consent_required");
    return { clientId, scopes: granted, accessToken: value.data.access_token, refreshToken: value.data.refresh_token,
      expiresAt: now() + value.data.expires_in * 1000 };
  }

  async function exchangeLinear(code: string, verifier: string, caller?: AbortSignal,
    remember?: (grant: GoogleWorkspaceCredentials) => Promise<void>) {
    caller?.throwIfAborted();
    // Once dispatched, finish reading the bounded token response even if the
    // browser leaves. Never strand a token just because the caller cancelled.
    const timeout = linearDeadline();
    const credentials = await getToken({ grant_type: "authorization_code", code, code_verifier: verifier,
      redirect_uri: redirectUri }, timeout, undefined, remember);
    const signal = caller ? AbortSignal.any([timeout, caller]) : timeout;
    signal.throwIfAborted();
    const reply = await requestLinearGraphql(fetcher, credentials.accessToken, {
      query: "query MatrixLinearConsentIdentity { viewer { id email } organization { id } }",
    }, signal);
    const account = identity.safeParse(reply.data);
    if (!account.success) throw new GoogleWorkspaceOAuthError("consent_required");
    return { subject: `${account.data.organization.id}:${account.data.viewer.id}`,
      email: account.data.viewer.email.toLowerCase(), credentials };
  }

  function refresh(previous: WorkspaceCredentials, caller?: AbortSignal, checkpoint?: RotationCheckpoint) {
    if (!("refreshToken" in previous) || previous.clientId !== clientId) {
      checkpoint?.declined?.();
      throw new GoogleWorkspaceOAuthError("consent_required");
    }
    return getToken({ grant_type: "refresh_token", refresh_token: previous.refreshToken }, linearDeadline(caller),
      previous, checkpoint?.issued, checkpoint?.declined);
  }

  return {
    clientId,
    authorize(state: string, verifier: string) {
      const url = new URL("https://linear.app/oauth/authorize");
      url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: "code",
        state, actor: "user", prompt: "consent", scope: scopes.join(","), code_challenge_method: "S256",
        code_challenge: createHash("sha256").update(verifier).digest("base64url") }).toString();
      return url.href;
    },
    exchangeLinear,
    exchange(code: string, verifier: string, caller?: AbortSignal) {
      return exchangeLinear(code, verifier, caller);
    },
    refresh,
    async refreshLinear(previous: Parameters<typeof refresh>[0], caller: AbortSignal | undefined,
      checkpoint: RotationCheckpoint) {
      // Only an ambiguous token request may be replayed. A received pair must
      // go through the durable receipt even if validation or storage fails.
      let ambiguous = true;
      try {
        return await refresh(previous, caller, {
          declined() { ambiguous = false; checkpoint.declined?.(); },
          issued(grant) { ambiguous = false; return checkpoint.issued(grant); },
        });
      } catch (error: unknown) {
        if (!ambiguous || !await checkpoint.canRetry?.()) throw error;
        // A later refusal cannot resolve the original request.
        return refresh(previous, caller, { issued: checkpoint.issued });
      }
    },
    async revoke(credentials: WorkspaceCredentials, caller?: AbortSignal) {
      if (!("refreshToken" in credentials) || credentials.clientId !== clientId) throw new GoogleWorkspaceOAuthError("consent_required");
      const signal = linearDeadline(caller);
      const response = await post(revokeEndpoint, { token: credentials.refreshToken, token_type_hint: "refresh_token" }, signal);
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
