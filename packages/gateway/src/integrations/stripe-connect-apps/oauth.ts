import { STRIPE_CONNECT_CALLBACK_PATH } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { GoogleWorkspaceOAuthError, type WorkspaceCredentials } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";

export const STRIPE_CONNECT_ORIGIN = "https://api.stripe.com";
export const STRIPE_CONNECT_SCOPE = "stripe_apps";
export const StripeConnectSubject = z.string().regex(/^acct_[A-Za-z0-9]{1,100}:(test|live)$/);
const developerKey = /^rk_(test|live)_[A-Za-z0-9]{8,490}$/;
const client = /^ca_[A-Za-z0-9]{1,128}$/;
const oauthToken = z.string().min(1).max(8192).regex(/^[A-Za-z0-9._~+\/=-]+$/);
const accountId = z.string().regex(/^acct_[A-Za-z0-9]{1,100}$/);
const tokenResult = z.object({ access_token: oauthToken, refresh_token: oauthToken, stripe_user_id: accountId,
  scope: z.literal(STRIPE_CONNECT_SCOPE), livemode: z.boolean(), token_type: z.literal("bearer") });
const tokenError = z.object({ error: z.string().max(64) });

export interface StripeConnectOAuthConfig {
  clientId: string;
  developerKey: string;
  redirectUri: string;
}

export function createStripeConnectOAuth(options: StripeConnectOAuthConfig & { fetcher?: typeof fetch; now?: () => number }) {
  const { clientId, redirectUri, fetcher = fetch, now = Date.now } = options;
  const callback = new URL(redirectUri);
  const mode = developerKey.exec(options.developerKey)?.[1];
  if (!mode || !client.test(clientId) || callback.protocol !== "https:" || callback.pathname !== STRIPE_CONNECT_CALLBACK_PATH
    || callback.username || callback.password || callback.hash || callback.search) throw new GoogleWorkspaceOAuthError();
  const authorization = `Basic ${Buffer.from(`${options.developerKey}:`).toString("base64")}`;
  const live = mode === "live";

  async function exchangeToken(params: Record<string, string>, caller?: AbortSignal) {
    const deadline = AbortSignal.timeout(10_000);
    const signal = caller ? AbortSignal.any([caller, deadline]) : deadline;
    const issueTime = now();
    const response = await withinIntegrationDeadline(() => fetcher(`${STRIPE_CONNECT_ORIGIN}/v1/oauth/token`, {
      method: "POST", redirect: "error", signal, body: new URLSearchParams(params), headers: {
        Authorization: authorization, "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json",
      },
    }), signal);
    if (!response.ok) {
      if (response.status === 400) {
        const detail = tokenError.safeParse(await readGoogleWorkspaceJson(response, 8192, signal));
        if (detail.success && detail.data.error === "invalid_grant") throw new GoogleWorkspaceOAuthError("invalid_grant");
      } else {
        discardGoogleWorkspaceBody(response.body);
      }
      throw new GoogleWorkspaceOAuthError();
    }
    const token = tokenResult.safeParse(await readGoogleWorkspaceJson(response, 64 * 1024, signal));
    if (!token.success || token.data.livemode !== live) throw new GoogleWorkspaceOAuthError("consent_required");
    return { clientId, scopes: [STRIPE_CONNECT_SCOPE], accessToken: token.data.access_token, refreshToken: token.data.refresh_token,
      subject: `${token.data.stripe_user_id}:${mode}`, expiresAt: issueTime + 3_600_000 };
  }

  return {
    authorize(state: string) {
      const url = new URL("https://marketplace.stripe.com/oauth/v2/authorize");
      url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, state }).toString();
      return url.href;
    },
    async exchange(code: string, _verifier: string, signal?: AbortSignal) {
      const credentials = await exchangeToken({ grant_type: "authorization_code", code }, signal);
      const [account] = credentials.subject.split(":");
      return { subject: credentials.subject, credentials, email: null,
        displayName: `Stripe ${live ? "live" : "test"} (${account})` };
    },
    async refresh(previous: WorkspaceCredentials, signal?: AbortSignal) {
      if (!("refreshToken" in previous) || previous.clientId !== clientId || !StripeConnectSubject.safeParse(previous.subject).success
        || !previous.subject?.endsWith(`:${mode}`)) throw new GoogleWorkspaceOAuthError("consent_required");
      const credentials = await exchangeToken({ grant_type: "refresh_token", refresh_token: previous.refreshToken }, signal);
      if (credentials.subject !== previous.subject) throw new GoogleWorkspaceOAuthError("invalid_grant");
      return credentials;
    },
  };
}
