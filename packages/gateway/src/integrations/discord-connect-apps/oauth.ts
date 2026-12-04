import { createHash } from "node:crypto";
import { DISCORD_CONNECT_CALLBACK_PATH } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { GoogleWorkspaceOAuthError, type WorkspaceCredentials } from "../google-workspace/oauth.js";
import { createDiscordHttp, discordDeadline, discordSnowflake, discordToken, DISCORD_ORIGIN, type DiscordHttp } from "./http.js";

export const DISCORD_CONNECT_SCOPES = ["identify", "guilds", "guilds.members.read"] as const;
const tokenReply = z.object({ token_type: z.string().regex(/^bearer$/i), access_token: discordToken,
  refresh_token: discordToken, expires_in: z.number().int().min(1).max(604_800), scope: z.string().max(4096) });
const accountReply = z.object({ id: discordSnowflake, username: z.string().trim().min(1).max(32),
  global_name: z.string().trim().min(1).max(64).nullable().optional(), bot: z.literal(false).optional() });

export function createDiscordConnectOAuth(options: {
  clientId: string; clientSecret: string; redirectUri: string; fetcher?: typeof fetch; now?: () => number;
}) {
  const { clientId, clientSecret, redirectUri, fetcher = fetch, now = Date.now } = options;
  const callback = new URL(redirectUri);
  if (!discordSnowflake.safeParse(clientId).success || !discordToken.safeParse(clientSecret).success
    || callback.protocol !== "https:" || callback.pathname !== DISCORD_CONNECT_CALLBACK_PATH
    || callback.username || callback.password || callback.hash || callback.search) throw new GoogleWorkspaceOAuthError();
  const auth = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;

  function requireStored(credentials: WorkspaceCredentials) {
    if (!("refreshToken" in credentials) || credentials.clientId !== clientId || !credentials.subject
      || !discordSnowflake.safeParse(credentials.subject).success || !discordToken.safeParse(credentials.refreshToken).success) {
      throw new GoogleWorkspaceOAuthError("consent_required");
    }
    return { subject: credentials.subject, refreshToken: credentials.refreshToken };
  }

  async function exchangeToken(http: DiscordHttp, params: Record<string, string>) {
    const reply = tokenReply.safeParse(await http.form("/oauth2/token", auth, new URLSearchParams(params)));
    if (!reply.success) throw new GoogleWorkspaceOAuthError();
    const { access_token, refresh_token, scope, expires_in } = reply.data;
    const scopes = scope.trim().split(/\s+/);
    return { clientId, accessToken: access_token, refreshToken: refresh_token, expiresAt: now() + expires_in * 1000,
      scopes: DISCORD_CONNECT_SCOPES.every(required => scopes.includes(required)) ? [...DISCORD_CONNECT_SCOPES] : [] };
  }

  async function accountFor(http: DiscordHttp, accessToken: string) {
    const account = accountReply.safeParse(await http.json("/users/@me", `Bearer ${accessToken}`, 64 * 1024));
    if (!account.success) throw new GoogleWorkspaceOAuthError("consent_required");
    return account.data;
  }

  return {
    authorize(state: string, verifier: string) {
      const url = new URL("/oauth2/authorize", DISCORD_ORIGIN);
      url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, state,
        response_type: "code", scope: DISCORD_CONNECT_SCOPES.join(" "), prompt: "consent",
        code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url") }).toString();
      return url.href;
    },
    async exchange(code: string, verifier: string, caller?: AbortSignal) {
      const http = createDiscordHttp(fetcher, discordDeadline(caller));
      const credentials = await exchangeToken(http, { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirectUri });
      if (!credentials.scopes.length) throw new GoogleWorkspaceOAuthError("consent_required");
      const account = await accountFor(http, credentials.accessToken);
      return { subject: account.id, email: null, displayName: account.global_name ?? account.username,
        credentials: { ...credentials, subject: account.id } };
    },
    async refresh(stored: WorkspaceCredentials, caller?: AbortSignal) {
      const { refreshToken, subject } = requireStored(stored);
      const http = createDiscordHttp(fetcher, discordDeadline(caller));
      const credentials = await exchangeToken(http, { grant_type: "refresh_token", refresh_token: refreshToken });
      return { ...credentials, subject };
    },
    async validateRefreshed(stored: WorkspaceCredentials, caller?: AbortSignal) {
      const { subject } = requireStored(stored);
      const grantedScopes: readonly string[] = stored.scopes;
      if (!DISCORD_CONNECT_SCOPES.every(scope => grantedScopes.includes(scope))) throw new GoogleWorkspaceOAuthError("invalid_grant");
      const http = createDiscordHttp(fetcher, discordDeadline(caller));
      const account = await accountFor(http, stored.accessToken);
      if (subject !== account.id) throw new GoogleWorkspaceOAuthError("invalid_grant");
    },
    async revoke(stored: WorkspaceCredentials, caller?: AbortSignal) {
      const { refreshToken } = requireStored(stored);
      const http = createDiscordHttp(fetcher, discordDeadline(caller));
      await http.form("/oauth2/token/revoke", auth, new URLSearchParams({ token: refreshToken, token_type_hint: "refresh_token" }));
    },
  };
}
