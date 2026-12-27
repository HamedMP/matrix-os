import { QUICKBOOKS_CONNECT_CALLBACK_PATH } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { GoogleWorkspaceOAuthError, type WorkspaceCredentials } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import { QUICKBOOKS_ACCOUNTING_SCOPE, QuickBooksEnvironment, QuickBooksRealm, quickBooksApiOrigins,
  quickBooksRealmOf, type QuickBooksClient } from "./identity.js";

const authorizationEndpoint = "https://appcenter.intuit.com/connect/oauth2";
const tokenEndpoint = "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer";
const revokeEndpoint = "https://developer.api.intuit.com/v2/oauth2/tokens/revoke";
const scopes = [QUICKBOOKS_ACCOUNTING_SCOPE];
const opaqueToken = z.string().min(1).max(16_384).regex(/^[^\s\x00-\x1f\x7f]+$/);
const authCode = opaqueToken.max(512);
const tokenReply = z.object({ access_token: opaqueToken, refresh_token: opaqueToken,
  expires_in: z.number().int().positive().max(86_400), token_type: z.string().regex(/^bearer$/i),
  scope: z.string().max(1024).optional() });
const tokenError = z.object({ error: z.string().max(64) });
const companyReply = z.object({ CompanyInfo: z.object({ Id: QuickBooksRealm, CompanyName: z.string().max(1024).optional() }) });
const responseCap = 64 * 1024;

export function createQuickBooksConnectOAuth(options: QuickBooksClient & {
  clientSecret: string;
  redirectUri: string;
  fetcher?: typeof fetch;
  now?: () => number;
}) {
  const { clientId, clientSecret, redirectUri, environment, fetcher = fetch, now = Date.now } = options;
  const callback = new URL(redirectUri);
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(clientId) || !opaqueToken.max(4096).safeParse(clientSecret).success
    || !QuickBooksEnvironment.safeParse(environment).success || callback.protocol !== "https:"
    || callback.pathname !== QUICKBOOKS_CONNECT_CALLBACK_PATH || callback.username || callback.password
    || redirectUri !== `${callback.origin}${QUICKBOOKS_CONNECT_CALLBACK_PATH}`) throw new GoogleWorkspaceOAuthError();
  const basic = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;
  const apiOrigin = quickBooksApiOrigins[environment];

  function requestSignal(caller?: AbortSignal) {
    const deadline = AbortSignal.timeout(10_000);
    return caller ? AbortSignal.any([deadline, caller]) : deadline;
  }

  async function exchangeToken(params: Record<string, string>, signal: AbortSignal) {
    const response = await withinIntegrationDeadline(() => fetcher(tokenEndpoint, {
      method: "POST", redirect: "error", signal, body: new URLSearchParams(params),
      headers: { Authorization: basic, Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    }), signal);
    if (!response.ok) {
      if (response.status === 400) {
        const error = tokenError.safeParse(await readGoogleWorkspaceJson(response, 8192, signal));
        if (error.success && error.data.error === "invalid_grant") throw new GoogleWorkspaceOAuthError("invalid_grant");
      } else {
        discardGoogleWorkspaceBody(response.body);
      }
      throw new GoogleWorkspaceOAuthError();
    }
    const parsed = tokenReply.safeParse(await readGoogleWorkspaceJson(response, responseCap, signal));
    if (!parsed.success) throw new GoogleWorkspaceOAuthError();
    const token = parsed.data;
    if (token.scope !== undefined && !token.scope.split(/\s+/).includes(QUICKBOOKS_ACCOUNTING_SCOPE)) {
      throw new GoogleWorkspaceOAuthError("consent_required");
    }
    return { clientId, accessToken: token.access_token, refreshToken: token.refresh_token,
      expiresAt: now() + token.expires_in * 1000, scopes };
  }

  function requireCurrentCredential(credential: WorkspaceCredentials) {
    if (!("refreshToken" in credential) || !("expiresAt" in credential) || credential.clientId !== clientId || !quickBooksRealmOf(credential.subject, environment)
      || !credential.scopes.includes(QUICKBOOKS_ACCOUNTING_SCOPE)) throw new GoogleWorkspaceOAuthError("consent_required");
    return credential;
  }

  return {
    authorize(state: string) {
      const url = new URL(authorizationEndpoint);
      url.search = new URLSearchParams({ client_id: clientId, response_type: "code", redirect_uri: redirectUri,
        state, scope: QUICKBOOKS_ACCOUNTING_SCOPE }).toString();
      return url.href;
    },
    async exchange(code: string, _verifier: string, caller?: AbortSignal, callbackRealm?: string) {
      const realm = QuickBooksRealm.safeParse(callbackRealm);
      if (!realm.success || !authCode.safeParse(code).success) throw new GoogleWorkspaceOAuthError("consent_required");
      const signal = requestSignal(caller);
      const credential = await exchangeToken({ grant_type: "authorization_code", code, redirect_uri: redirectUri }, signal);
      // A realm returned in the browser is only trusted after Intuit accepts the grant for that exact company.
      const response = await withinIntegrationDeadline(() => fetcher(
        `${apiOrigin}/v3/company/${realm.data}/companyinfo/${realm.data}?minorversion=75`, {
          method: "GET", redirect: "error", signal, headers: { Authorization: `Bearer ${credential.accessToken}`, Accept: "application/json" },
        }), signal);
      if (!response.ok) {
        discardGoogleWorkspaceBody(response.body);
        throw new GoogleWorkspaceOAuthError("consent_required");
      }
      const company = companyReply.safeParse(await readGoogleWorkspaceJson(response, responseCap, signal));
      if (!company.success) throw new GoogleWorkspaceOAuthError("consent_required");
      const subject = `${environment}:${realm.data}`;
      const displayName = company.data.CompanyInfo.CompanyName?.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 100) || "QuickBooks company";
      return { subject, email: null, displayName, credentials: { ...credential, subject } };
    },
    async refresh(previous: WorkspaceCredentials, caller?: AbortSignal) {
      const credential = requireCurrentCredential(previous);
      const token = await exchangeToken({ grant_type: "refresh_token", refresh_token: credential.refreshToken }, requestSignal(caller));
      return { ...token, subject: credential.subject };
    },
    async revoke(previous: WorkspaceCredentials, caller?: AbortSignal) {
      const credential = requireCurrentCredential(previous);
      const signal = requestSignal(caller);
      const response = await withinIntegrationDeadline(() => fetcher(revokeEndpoint, {
        method: "POST", redirect: "error", signal, body: JSON.stringify({ token: credential.refreshToken }),
        headers: { Authorization: basic, Accept: "application/json", "Content-Type": "application/json" },
      }), signal);
      discardGoogleWorkspaceBody(response.body);
      if (!response.ok) throw new GoogleWorkspaceOAuthError();
    },
  };
}
