import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { POSTHOG_OAUTH_SERVICE_ID } from "@matrix-os/contracts/integration-marketplace";
import { remoteMcpCatalogEntryForUrl } from "@matrix-os/contracts/remote-mcp-catalog";
import { createOAuthDeadline, withinOAuthDeadline, pinnedOAuthRequest as pinnedRequest } from "./oauth-request.js";
import { resolveCustomMcpOAuthAuthorization } from "./oauth-refresh.js";
import { registerOAuthClient, oauthClientRequest, type OAuthClientRegistration } from "./oauth-client.js";
import type { RegisteredMcpOAuthClient, RegisteredMcpOAuthClients } from "./catalog-presets.js";
import type { PlatformDb, CustomMcpServerBrokerRow } from "../../platform-db.js";
import {
  decryptCustomMcpOAuthState,
  decryptCustomMcpCredential,
  encryptCustomMcpOAuthState,
  encryptCustomMcpCredential,
} from "./crypto.js";
import { validateCustomMcpUrl } from "./security.js";
import { CustomMcpBrokerError, CustomMcpRefreshPendingError, isCustomMcpRefreshClaimActive, type CustomMcpCredential, type PostHogReconnect } from "./broker.js";

const STATE_TTL_MS = 10 * 60 * 1000;

interface OAuthMetadata {
  client_id_metadata_document_supported?: boolean;
  issuer?: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  revocation_endpoint?: string;
  code_challenge_methods_supported?: string[];
  scopes_supported?: string[];
  token_endpoint_auth_methods_supported?: string[];
}

interface ProtectedResourceMetadata {
  resource: string;
  authorization_servers: string[];
  scopes_supported?: string[];
}

interface OAuthTokenResponse {
  access_token: string;
  token_type: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
}

interface AuthorizationPlan {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  revocationEndpoint?: string;
  resource: string;
  clientIssuer: string;
  scopes: string[];
  client: OAuthClientRegistration;
  /** Catalog id of the Matrix-owned app; its secret is injected per request, never stored. */
  registeredClient?: string;
}

/** Pinned catalog endpoints: no vendor metadata is fetched for Matrix-owned apps. */
function registeredClientPlan(client: RegisteredMcpOAuthClient, requestedScopes: readonly string[] | undefined): AuthorizationPlan {
  const { pinned } = client;
  return {
    authorizationEndpoint: pinned.authorizationEndpoint,
    tokenEndpoint: pinned.tokenEndpoint,
    revocationEndpoint: pinned.revocationEndpoint,
    resource: pinned.resource,
    clientIssuer: canonicalIssuer(new URL(pinned.tokenEndpoint).origin),
    scopes: requestedScopes ? [...requestedScopes] : [...pinned.scopes],
    client: { clientId: client.clientId },
    registeredClient: client.catalogId,
  };
}

function exactStateMatch(left: string | undefined, right: string): boolean {
  if (!left) return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function protectedResourceMetadataUrl(endpoint: string): string {
  const url = new URL(endpoint);
  const suffix = url.pathname === "/" ? "" : url.pathname;
  url.pathname = `/.well-known/oauth-protected-resource${suffix}`;
  url.search = "";
  return url.href;
}

function authorizationMetadataUrl(server: string): string {
  const url = new URL(server);
  url.pathname = "/.well-known/oauth-authorization-server";
  url.search = "";
  url.hash = "";
  return url.href;
}

function assertObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("OAuth metadata is invalid");
  }
  return value as Record<string, unknown>;
}

function parseProtectedMetadata(value: unknown): ProtectedResourceMetadata {
  const object = assertObject(value);
  if (typeof object.resource !== "string"
    || !Array.isArray(object.authorization_servers)
    || !object.authorization_servers.every((entry) => typeof entry === "string")
    || object.authorization_servers.length < 1) {
    throw new Error("OAuth protected resource metadata is invalid");
  }
  return object as unknown as ProtectedResourceMetadata;
}

function parseOAuthMetadata(value: unknown): OAuthMetadata {
  const object = assertObject(value);
  if (typeof object.authorization_endpoint !== "string" || typeof object.token_endpoint !== "string") {
    throw new Error("OAuth authorization server metadata is invalid");
  }
  for (const optionalUrl of ["issuer", "registration_endpoint", "revocation_endpoint"] as const) {
    if (object[optionalUrl] !== undefined && typeof object[optionalUrl] !== "string") {
      throw new Error("OAuth authorization server metadata is invalid");
    }
  }
  if (Array.isArray(object.code_challenge_methods_supported)
    && !object.code_challenge_methods_supported.includes("S256")) {
    throw new Error("OAuth server does not support PKCE S256");
  }
  return object as unknown as OAuthMetadata;
}

function canonicalIssuer(value: string): string {
  const url = new URL(value);
  url.search = "";
  url.hash = "";
  if (url.pathname === "/") url.pathname = "";
  return url.href;
}

export class CustomMcpOAuthManager {
  private readonly configuredClientId: string | undefined;

  constructor(private readonly options: {
    db: PlatformDb;
    encryptionKey: Buffer;
    clientId?: string;
    /** Public HTTPS metadata document owned by Matrix, used only with advertised CIMD support. */
    clientMetadataUrl?: string;
    redirectUri: string;
    scopes?: string[];
    now?: () => Date;
    request?: typeof pinnedRequest;
    validateUrl?: typeof validateCustomMcpUrl;
    /** Matrix-owned vendor apps for registered-client catalog presets (platform only). */
    registeredClients?: RegisteredMcpOAuthClients;
  }) {
    const redirect = new URL(options.redirectUri);
    if (redirect.protocol !== "https:") throw new Error("Custom MCP OAuth redirect URI must use HTTPS");
    this.configuredClientId = options.clientId?.trim() || undefined;
    if (options.clientMetadataUrl) {
      const metadataUrl = new URL(options.clientMetadataUrl);
      if (metadataUrl.protocol !== "https:" || metadataUrl.origin !== redirect.origin
        || metadataUrl.username || metadataUrl.password || metadataUrl.hash || metadataUrl.search) {
        throw new Error("OAuth client metadata must be hosted on the callback origin");
      }
    }
  }

  async start(userId: string, serverId: string, options?: { scopes?: readonly string[]; managedWriteAccess?: boolean }): Promise<string> {
    const signal = createOAuthDeadline();
    return withinOAuthDeadline(this.startWithinDeadline(userId, serverId, signal, options), signal);
  }

  private async startWithinDeadline(userId: string, serverId: string, signal: AbortSignal, options?: { scopes?: readonly string[]; managedWriteAccess?: boolean }): Promise<string> {
    const row = await withinOAuthDeadline(this.requireOAuthRow(userId, serverId), signal);
    // A failed removal retains the grant for revocation retry. Reconnect must
    // not overwrite that evidence with a new grant or begin remote discovery.
    const existingCredential = this.decrypt(userId, row);
    if (existingCredential.oauth?.removing) throw new CustomMcpBrokerError("action_required");
    if (existingCredential.oauth && isCustomMcpRefreshClaimActive(existingCredential.oauth, this.options.now?.() ?? new Date())) {
      throw new CustomMcpRefreshPendingError();
    }
    const now = () => this.options.now?.() ?? new Date();
    const request = (input: Parameters<typeof pinnedRequest>[0]) => {
      signal.throwIfAborted();
      return withinOAuthDeadline((this.options.request ?? pinnedRequest)({ ...input, signal }), signal);
    };
    const validateUrl = (url: string) => {
      signal.throwIfAborted();
      return withinOAuthDeadline((this.options.validateUrl ?? validateCustomMcpUrl)(url), signal);
    };
    const registered = this.options.registeredClients?.forServerUrl(row.url);
    const plan = registered
      ? registeredClientPlan(registered, options?.scopes)
      : await this.discoverPlan(row, existingCredential, now(), request, validateUrl, signal, options?.scopes);
    const { client, clientIssuer, scopes } = plan;
    const reconnect = row.preset_id === POSTHOG_OAUTH_SERVICE_ID && row.enabled && row.status === "ready";
    const state = encryptCustomMcpOAuthState({
      userId, serverId, ...(reconnect ? { kind: "posthog_reconnect" } : {}),
    }, this.options.encryptionKey);
    const verifier = randomBytes(64).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const issuedAt = now();
    const { clientId } = client;
    const sameIssuer = existingCredential.oauth?.clientIssuer === clientIssuer
      && existingCredential.oauth?.registeredClient === plan.registeredClient;
    const credential: CustomMcpCredential = {
      oauth: {
        ...(reconnect || (existingCredential.oauth?.clientIssuer && !sameIssuer) ? {} : existingCredential.oauth),
        ...(row.preset_id === POSTHOG_OAUTH_SERVICE_ID && existingCredential.oauth?.postHogConnectionId
          ? { postHogConnectionId: existingCredential.oauth.postHogConnectionId } : {}),
        refreshing: undefined,
        refreshStartedAt: undefined,
        state,
        stateExpiresAt: new Date(issuedAt.getTime() + STATE_TTL_MS).toISOString(),
        verifier,
        tokenEndpoint: plan.tokenEndpoint,
        authorizationEndpoint: plan.authorizationEndpoint,
        resource: plan.resource,
        revocationEndpoint: plan.revocationEndpoint,
        registeredClient: plan.registeredClient,
        clientId,
        clientSecret: client.clientSecret,
        clientSecretExpiresAt: client.clientSecretExpiresAt,
        tokenEndpointAuthMethod: client.tokenEndpointAuthMethod,
        clientIssuer,
        redirectUri: this.options.redirectUri,
        scopes,
        grantedScopes: undefined,
        managedWriteAccess: options?.managedWriteAccess === true,
      },
    } as CustomMcpCredential;
    signal.throwIfAborted();
    // Keep the active grant usable during consent. There is only one pending
    // attempt per connection, and every start supersedes the previous attempt.
    const saved: CustomMcpCredential = reconnect ? { ...existingCredential,
      pendingPostHog: { revision: row.revision, oauth: credential.oauth! } } : credential;
    const encrypted = encryptCustomMcpCredential(saved, this.options.encryptionKey, { userId, serverId: row.id });
    if (!await withinOAuthDeadline(this.options.db.updateCustomMcpCredentialsIfCurrent(
      row.id, userId, row.revision, row.encrypted_credentials ?? null, encrypted, reconnect ? "ready" : "auth_required", !reconnect,
    ), signal)) throw new CustomMcpBrokerError("conflict");

    const authorizationUrl = new URL(plan.authorizationEndpoint);
    authorizationUrl.searchParams.set("response_type", "code");
    authorizationUrl.searchParams.set("client_id", clientId);
    authorizationUrl.searchParams.set("redirect_uri", this.options.redirectUri);
    authorizationUrl.searchParams.set("code_challenge", challenge);
    authorizationUrl.searchParams.set("code_challenge_method", "S256");
    authorizationUrl.searchParams.set("state", state);
    authorizationUrl.searchParams.set("resource", plan.resource);
    if (scopes.length > 0) authorizationUrl.searchParams.set("scope", scopes.join(" "));
    return authorizationUrl.href;
  }

  /** Discovery for DCR/CIMD/configured clients from vendor-advertised (validated) metadata. */
  private async discoverPlan(
    row: CustomMcpServerBrokerRow,
    existingCredential: CustomMcpCredential,
    now: Date,
    request: (input: Parameters<typeof pinnedRequest>[0]) => ReturnType<typeof pinnedRequest>,
    validateUrl: (url: string) => ReturnType<typeof validateCustomMcpUrl>,
    signal: AbortSignal,
    requestedScopes: readonly string[] | undefined,
  ): Promise<AuthorizationPlan> {
    const resourceResponse = await request({
      method: "GET",
      url: protectedResourceMetadataUrl(row.url),
    });
    if (resourceResponse.status !== 200) throw new CustomMcpBrokerError("upstream");
    const resource = parseProtectedMetadata(resourceResponse.body);
    await validateUrl(resource.resource);
    const configuredEndpoint = new URL(row.url);
    const resourceEndpoint = new URL(resource.resource);
    if (configuredEndpoint.origin !== resourceEndpoint.origin) {
      throw new CustomMcpBrokerError("invalid", "OAuth resource audience mismatch");
    }
    const authorizationServer = resource.authorization_servers[0]!;
    await validateUrl(authorizationServer);
    const metadataResponse = await request({
      method: "GET",
      url: authorizationMetadataUrl(authorizationServer),
    });
    if (metadataResponse.status !== 200) throw new CustomMcpBrokerError("upstream");
    const metadata = parseOAuthMetadata(metadataResponse.body);
    const clientIssuer = canonicalIssuer(metadata.issuer ?? authorizationServer);
    if (metadata.issuer
      && canonicalIssuer(metadata.issuer) !== canonicalIssuer(authorizationServer)) {
      throw new CustomMcpBrokerError("upstream");
    }
    await Promise.all([
      validateUrl(clientIssuer),
      validateUrl(metadata.authorization_endpoint),
      validateUrl(metadata.token_endpoint),
      ...(metadata.revocation_endpoint ? [validateUrl(metadata.revocation_endpoint)] : []),
      ...(metadata.registration_endpoint ? [validateUrl(metadata.registration_endpoint)] : []),
    ]);

    const catalogEntry = remoteMcpCatalogEntryForUrl(row.url);
    const scopes = requestedScopes ?? this.options.scopes ?? catalogEntry?.oauthScopes
      ?? resource.scopes_supported ?? metadata.scopes_supported ?? [];
    if (!Array.isArray(scopes) || scopes.length > 100 || !scopes.every(scope =>
      typeof scope === "string" && scope.length > 0 && scope.length <= 256 && !/[\s\x00-\x1f\x7f]/.test(scope))) {
      throw new CustomMcpBrokerError("upstream");
    }
    const sameIssuer = existingCredential.oauth?.clientIssuer === clientIssuer && !existingCredential.oauth?.registeredClient;
    const secretExpiry = existingCredential.oauth?.clientSecretExpiresAt;
    const secretExpired = secretExpiry !== undefined && secretExpiry !== 0 && secretExpiry <= now.getTime() / 1000;
    const existingClient = sameIssuer && !secretExpired && existingCredential.oauth?.clientId ? {
      clientId: existingCredential.oauth.clientId,
      clientSecret: existingCredential.oauth.clientSecret,
      clientSecretExpiresAt: existingCredential.oauth.clientSecretExpiresAt,
      tokenEndpointAuthMethod: existingCredential.oauth.tokenEndpointAuthMethod,
    } : undefined;
    const configuredClientId = this.configuredClientId
      ?? (metadata.client_id_metadata_document_supported === true ? this.options.clientMetadataUrl : undefined);
    if (!existingClient && !configuredClientId && catalogEntry?.oauthClientApprovalRequired) {
      throw new CustomMcpBrokerError("oauth_client_approval_required");
    }
    const client = existingClient ?? (configuredClientId ? { clientId: configuredClientId } : await registerOAuthClient({
      endpoint: metadata.registration_endpoint, methods: metadata.token_endpoint_auth_methods_supported,
      redirectUri: this.options.redirectUri, signal, request,
    }));
    return {
      authorizationEndpoint: metadata.authorization_endpoint,
      tokenEndpoint: metadata.token_endpoint,
      revocationEndpoint: metadata.revocation_endpoint,
      resource: resource.resource,
      clientIssuer,
      scopes: [...scopes],
      client,
    };
  }

  async complete(state: string, code: string,
    activatePostHog?: (revision: number, replacement: PostHogReconnect) => Promise<number>,
  ): Promise<{ serverId: string; revision?: number }> {
    let binding: { userId: string; serverId: string };
    try {
      const decoded = decryptCustomMcpOAuthState<unknown>(state, this.options.encryptionKey);
      if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
        throw new Error("Invalid OAuth state payload");
      }
      const { userId, serverId } = decoded as Record<string, unknown>;
      if (typeof userId !== "string" || userId.length < 1 || userId.length > 128
        || typeof serverId !== "string" || serverId.length < 1 || serverId.length > 128) {
        throw new Error("Invalid OAuth state binding");
      }
      binding = { userId, serverId };
    } catch (error: unknown) {
      throw new CustomMcpBrokerError("invalid");
    }
    const { userId, serverId } = binding;
    const row = await this.options.db.getCustomMcpServerForBroker(serverId, userId);
    if (!row?.encrypted_credentials || row.auth_mode !== "oauth") {
      throw new CustomMcpBrokerError("invalid");
    }
    const credential = this.decrypt(userId, row);
    const attempt = credential.pendingPostHog;
    if (attempt && (!activatePostHog || row.preset_id !== POSTHOG_OAUTH_SERVICE_ID || row.user_id !== userId
      || !row.enabled || row.status !== "ready" || row.revision !== attempt.revision
      || credential.oauth?.removing || credential.oauth?.refreshing)) throw new CustomMcpBrokerError("invalid");
    const selected = attempt ? attempt.oauth : credential.oauth;
    if (!selected || !exactStateMatch(selected.state, state)) throw new CustomMcpBrokerError("invalid");
    const oauth = selected as NonNullable<CustomMcpCredential["oauth"]> & {
      clientId: string;
      redirectUri: string;
      scopes?: string[];
    };
    const now = this.options.now?.() ?? new Date();
    if (!oauth.stateExpiresAt || new Date(oauth.stateExpiresAt).getTime() <= now.getTime()
      || !oauth.verifier || !oauth.tokenEndpoint || !oauth.resource) {
      throw new CustomMcpBrokerError("invalid");
    }
    // Consume state once, including across concurrent callbacks. The encrypted
    // claim also fences refresh, removal and a new attempt during exchange.
    const claimedCredential: CustomMcpCredential = attempt
      ? { ...credential, pendingPostHog: undefined }
      : { oauth: { ...oauth, state: undefined, stateExpiresAt: undefined } };
    const encryptedClaim = encryptCustomMcpCredential(claimedCredential, this.options.encryptionKey, { userId, serverId });
    let revision = row.revision;
    if (attempt) {
      if (!await this.options.db.updateCustomMcpCredentialsIfCurrent(
        serverId, userId, revision, row.encrypted_credentials, encryptedClaim, "ready", false,
      )) throw new CustomMcpBrokerError("invalid");
    } else {
      const claimed = await this.options.db.updateCustomMcpServer(serverId, userId, revision, {
        encryptedCredentials: encryptedClaim, status: "auth_required",
      });
      if (!claimed) throw new CustomMcpBrokerError("invalid");
      revision = claimed.revision;
    }
    const token = await this.exchangeToken(oauth.tokenEndpoint, {
      grant_type: "authorization_code",
      code,
      client_id: oauth.clientId,
      redirect_uri: oauth.redirectUri,
      code_verifier: oauth.verifier,
      resource: oauth.resource,
    }, oauth);
    const next: CustomMcpCredential = {
      oauth: {
        ...oauth,
        state: undefined,
        stateExpiresAt: undefined,
        verifier: undefined,
        refreshing: undefined,
        refreshStartedAt: undefined,
        accessToken: token.access_token,
        // Hosted MCP does not attest the PostHog account or region. A new consent
        // after activation needs a new Connect Apps selection, even on the same server.
        ...(row.preset_id === POSTHOG_OAUTH_SERVICE_ID && row.discovered_at
          ? { postHogConnectionId: randomUUID() } : {}),
        refreshToken: token.refresh_token,
        grantedScopes: token.scope === undefined ? [...(oauth.scopes ?? [])] : token.scope.split(" ").filter(Boolean),
        expiresAt: token.expires_in
          ? new Date(now.getTime() + token.expires_in * 1_000).toISOString()
          : undefined,
      },
    };
    if (attempt && activatePostHog) {
      const encryptedCredentials = encryptCustomMcpCredential(next, this.options.encryptionKey, { userId, serverId });
      revision = await activatePostHog(revision, { serverId, expectedEncryptedCredentials: encryptedClaim, encryptedCredentials });
    } else {
      await this.persistCredential(userId, { ...row, revision }, next, "disabled");
    }
    return { serverId, revision };
  }

  async resolveAuthorization(userId: string, row: CustomMcpServerBrokerRow): Promise<string | undefined> {
    return resolveCustomMcpOAuthAuthorization({ db: this.options.db, encryptionKey: this.options.encryptionKey,
      userId, row, now: this.options.now?.() ?? new Date(), configuredClientId: this.configuredClientId,
      assertClient: oauth => { this.withRegisteredClient(oauth); },
      exchangeToken: (endpoint, fields, oauth) => this.exchangeToken(endpoint, fields, oauth) });
  }

  async revoke(credential: CustomMcpCredential): Promise<void> {
    const oauth = credential.oauth as (NonNullable<CustomMcpCredential["oauth"]> & {
      revocationEndpoint?: string;
      clientId?: string;
    }) | undefined;
    if (!oauth?.revocationEndpoint) return;
    const token = oauth.refreshToken ?? oauth.accessToken;
    if (!token) return;
    const clientId = oauth.clientId ?? this.configuredClientId;
    if (!clientId) throw new CustomMcpBrokerError("action_required");
    const client = this.withRegisteredClient(oauth);
    if (client?.registeredClient && oauth.revocationEndpoint !== this.options.registeredClients?.forCatalogId(client.registeredClient)?.pinned.revocationEndpoint) {
      throw new CustomMcpBrokerError("action_required");
    }
    const input = oauthClientRequest({
      token,
      client_id: clientId,
    }, client);
    const response = await (this.options.request ?? pinnedRequest)({
      method: "POST",
      url: oauth.revocationEndpoint,
      ...input,
    });
    if (response.status < 200 || response.status >= 300) throw new Error("OAuth revocation failed");
  }

  /**
   * Inject the Matrix-owned app secret for a registered-client grant. The grant
   * must still match the configured app and its pinned token endpoint; a
   * removed or rotated app requires the owner to reconnect.
   */
  private withRegisteredClient(oauth: CustomMcpCredential["oauth"]): CustomMcpCredential["oauth"] {
    if (!oauth?.registeredClient) return oauth;
    const client = this.options.registeredClients?.forCatalogId(oauth.registeredClient);
    if (!client || client.clientId !== oauth.clientId || oauth.tokenEndpoint !== client.pinned.tokenEndpoint
      || oauth.clientSecret !== undefined) {
      throw new CustomMcpBrokerError("action_required");
    }
    return { ...oauth, clientSecret: client.clientSecret, tokenEndpointAuthMethod: client.pinned.tokenEndpointAuthMethod };
  }

  private async exchangeToken(endpoint: string, fields: Record<string, string>, oauth?: CustomMcpCredential["oauth"]): Promise<OAuthTokenResponse> {
    const client = this.withRegisteredClient(oauth);
    if (client?.registeredClient && endpoint !== client.tokenEndpoint) throw new CustomMcpBrokerError("action_required");
    const input = oauthClientRequest(fields, client);
    const response = await (this.options.request ?? pinnedRequest)({
      method: "POST",
      url: endpoint,
      ...input,
    });
    if (response.status < 200 || response.status >= 300) throw new CustomMcpBrokerError("upstream");
    const object = assertObject(response.body);
    if (typeof object.access_token !== "string" || object.access_token.length < 1 || object.access_token.length > 8192 || /[\s\x00-\x1f\x7f]/.test(object.access_token)
      || (object.refresh_token !== undefined && (typeof object.refresh_token !== "string" || object.refresh_token.length < 1 || object.refresh_token.length > 8192 || /[\s\x00-\x1f\x7f]/.test(object.refresh_token)))
      || (object.expires_in !== undefined && (typeof object.expires_in !== "number" || !Number.isInteger(object.expires_in) || object.expires_in < 1 || object.expires_in > 31_536_000))
      || (object.scope !== undefined && (typeof object.scope !== "string" || object.scope.length > 8192
        || /[\x00-\x1f\x7f]/.test(object.scope) || object.scope.split(" ").filter(Boolean).length > 100
        || object.scope.split(" ").some(scope => scope.length > 256)))
      || typeof object.token_type !== "string"
      || object.token_type.toLowerCase() !== "bearer") {
      throw new CustomMcpBrokerError("upstream");
    }
    return object as unknown as OAuthTokenResponse;
  }

  private async requireOAuthRow(userId: string, serverId: string): Promise<CustomMcpServerBrokerRow> {
    const row = await this.options.db.getCustomMcpServerForBroker(serverId, userId);
    if (!row) throw new CustomMcpBrokerError("not_found");
    if (row.auth_mode !== "oauth") throw new CustomMcpBrokerError("invalid");
    return row;
  }

  private decrypt(userId: string, row: CustomMcpServerBrokerRow): CustomMcpCredential {
    if (!row.encrypted_credentials) return {};
    return decryptCustomMcpCredential<CustomMcpCredential>(
      row.encrypted_credentials,
      this.options.encryptionKey,
      { userId, serverId: row.id },
    );
  }

  private async persistCredential(
    userId: string,
    row: CustomMcpServerBrokerRow,
    credential: CustomMcpCredential,
    status: CustomMcpServerBrokerRow["status"],
    advanceRevision = false,
  ): Promise<void> {
    const encrypted = encryptCustomMcpCredential(
      credential,
      this.options.encryptionKey,
      { userId, serverId: row.id },
    );
    if (!await this.options.db.updateCustomMcpCredentials(
      row.id,
      userId,
      row.revision,
      encrypted,
      status,
      advanceRevision,
    )) {
      throw new CustomMcpBrokerError("conflict");
    }
  }
}
