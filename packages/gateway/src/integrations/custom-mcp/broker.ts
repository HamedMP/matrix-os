import { POSTHOG_REST_PRESETS, POSTHOG_REST_REGION, postHogRestAction, postHogRestRegionForPreset,
  type PostHogRestRegion } from "@matrix-os/contracts/posthog-rest-integration";
import { FIGMA_ACTIONS, FIGMA_REST_PRESET } from "@matrix-os/contracts/figma-integration";
import { POSTHOG_OAUTH_SERVICE_ID } from "@matrix-os/contracts/integration-marketplace";
import { postHogCoreAction, postHogCoreTools, type PostHogCorePlanner } from "./posthog-core.js";
import { MANAGED_INTEGRATIONS, managedToolWriteRequirements } from "@matrix-os/contracts/managed-integrations";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { CustomMcpServerBrokerRow, PlatformDb, UpdateCustomMcpServerInput } from "../../platform-db.js";
import {
  decryptCustomMcpCredential,
  encryptCustomMcpCredential,
} from "./crypto.js";
import { MANAGED_POSTHOG_TRENDS, MAX_CUSTOM_MCP_TOOLS, RemoteMcpClient } from "./client.js";
import { customMcpArgumentsDigest } from "./approval-digest.js";
import type { McpProgressListener } from "./tool-progress.js";
import { validateCustomMcpUrl } from "./security.js";
import { hasManagedSettingsClaim } from "./managed-settings-claim.js";
import type {
  CustomMcpApproval,
  CustomMcpAuthMode,
  CustomMcpServer,
  CustomMcpServerProjection,
  CustomMcpStatus,
  CustomMcpTool,
} from "./types.js";

const PENDING_TTL_MS = 24 * 60 * 60 * 1000;
const REFRESH_LEASE_MS = 30_000;

/** Only the managed callback supplies this sealed candidate. Never expose it on the wire. */
export interface PostHogReconnect {
  serverId: string;
  expectedEncryptedCredentials: string;
  encryptedCredentials: string;
}

export interface CustomMcpCredential {
  /** Fingerprint only. Never persist a second access token while switching grants. */
  pendingPostHogProjection?: { revision: number; digest: string; observedDigest?: string; startedAt: number };
  pendingPostHog?: { revision: number; oauth: NonNullable<CustomMcpCredential["oauth"]> };
  authorization?: string;
  oauth?: {
    accessToken?: string;
    /** Connect Apps selection for a replacement hosted PostHog grant. Token refresh preserves it. */
    postHogConnectionId?: string;
    refreshToken?: string;
    expiresAt?: string;
    state?: string;
    stateExpiresAt?: string;
    verifier?: string;
    tokenEndpoint?: string;
    authorizationEndpoint?: string;
    resource?: string;
    revocationEndpoint?: string;
    clientId?: string;
    clientIssuer?: string;
    /** Catalog id of the Matrix-owned vendor app; its secret is never stored here. */
    registeredClient?: string;
    /** Retained only in the owner/server encrypted credential envelope. */
    clientSecret?: string;
    clientSecretExpiresAt?: number;
    tokenEndpointAuthMethod?: "none" | "client_secret_basic" | "client_secret_post";
    redirectUri?: string;
    scopes?: string[];
    grantedScopes?: string[];
    /** Fresh owner consent for curated managed writes; absent legacy grants stay read-only. */
    managedWriteAccess?: boolean;
    /** Credential refresh lease; does not change the projection policy revision. */
    refreshing?: boolean;
    refreshStartedAt?: string;
    /** Removal owns this grant until revocation and deletion succeed. */
    removing?: boolean;
  };
}

interface ReconnectProjection {
  upsert(server: CustomMcpServerProjection): Promise<void>;
  read(serverId: string): Promise<unknown>;
  committed?(server: CustomMcpServerProjection): void;
}

export interface CustomMcpProjectionBroker {
  prepareReconnect?(userId: string): Promise<ReconnectProjection>;
  upsert(userId: string, server: CustomMcpServerProjection): Promise<void>;
  remove(userId: string, serverId: string): Promise<void>;
  read?(userId: string, serverId: string): Promise<CustomMcpServerProjection | null>;
}

async function stageReconnectProjection(target: ReconnectProjection, candidate: CustomMcpServer): Promise<void> {
  const expected = toProjection(candidate);
  try {
    await target.upsert(expected);
  } catch (writeError) {
    // A lost response is not evidence of failure or success. Only the exact
    // primary policy, including every tool and revision, confirms this write.
    if (!isDeepStrictEqual(await target.read(expected.id), expected)) throw writeError;
  }
}

export interface CreateCustomMcpInput {
  name: string;
  url: string;
  authMode: CustomMcpAuthMode;
  credential?: string;
}

export interface PatchCustomMcpInput {
  revision: number;
  name?: string;
  enabled?: boolean;
  tools?: Array<{
    name: string;
    enabled: boolean;
    approval: CustomMcpApproval;
  }>;
}

export class CustomMcpBrokerError extends Error {
  constructor(
    readonly code: "not_found" | "conflict" | "invalid" | "forbidden" | "upstream" | "action_required"
      | "oauth_client_setup_required" | "oauth_client_approval_required",
    message = "Custom MCP operation failed",
  ) {
    super(message);
    this.name = "CustomMcpBrokerError";
  }
}

/** Shared lease semantics for OAuth authorization and connection removal. */
export function isCustomMcpRefreshClaimActive(oauth: CustomMcpCredential["oauth"], now: Date): boolean {
  if (!oauth?.refreshing) return false;
  const startedAt = typeof oauth.refreshStartedAt === "string" ? Date.parse(oauth.refreshStartedAt) : NaN;
  return Number.isFinite(startedAt) && startedAt <= now.getTime() && now.getTime() - startedAt < REFRESH_LEASE_MS;
}

/** Contention is transient; no caller may retry the rotating token itself. */
export class CustomMcpRefreshPendingError extends CustomMcpBrokerError {
  readonly refreshPending = true;
  readonly retryAfterMs = 1_000;
  constructor() { super("upstream"); this.name = "CustomMcpRefreshPendingError"; }
}

function toProjection(server: CustomMcpServer): CustomMcpServerProjection {
  return {
    id: server.id,
    name: server.name,
    url: server.url,
    authMode: server.authMode,
    enabled: server.enabled,
    revision: server.revision,
    tools: server.tools.map((tool) => ({
      name: tool.name,
      enabled: tool.enabled,
      approval: tool.approval,
    })),
  };
}

function authorizationFor(
  authMode: CustomMcpAuthMode,
  credential: string | undefined,
): CustomMcpCredential | undefined {
  if (authMode === "none" || authMode === "oauth") return undefined;
  if (!credential || credential.length > 8_192) {
    throw new CustomMcpBrokerError("invalid", "Credential is required");
  }
  return authMode === "bearer"
    ? { authorization: `Bearer ${credential}` }
    : { authorization: `X-API-Key ${credential}` };
}

type ManagedRestCall = (input: { userId: string; connectionId: string; actionId: string;
  params?: Record<string, unknown>; signal?: AbortSignal }, revision: number) => Promise<unknown>;

export class CustomMcpBroker {
  private readonly client: RemoteMcpClient;

  constructor(private readonly options: {
    db: PlatformDb;
    encryptionKey: Buffer;
    projection: CustomMcpProjectionBroker;
    client?: RemoteMcpClient;
    now?: () => Date;
    validateUrl?: typeof validateCustomMcpUrl;
    revokeOAuth?: (credential: CustomMcpCredential) => Promise<void>;
    postHogCore?: PostHogCorePlanner;
    /** Provider-specific REST presets must revoke their own grant before deletion. */
    removeManagedPreset?: (userId: string, row: NonNullable<Awaited<ReturnType<PlatformDb["getCustomMcpServerForBroker"]>>>, runtimeDestroyed: boolean) => Promise<boolean>;
    figmaRest?: { configured: boolean; call: ManagedRestCall };
    postHogRest?: { configured(region: PostHogRestRegion): boolean; call: ManagedRestCall };
    resolveOAuthAuthorization?: (
      userId: string,
      row: NonNullable<Awaited<ReturnType<PlatformDb["getCustomMcpServerForBroker"]>>>,
    ) => Promise<string | undefined>;
  }) {
    this.client = options.client ?? new RemoteMcpClient();
  }

  async shutdown(): Promise<void> {
    await this.client.shutdown();
  }

  async list(userId: string): Promise<CustomMcpServer[]> {
    return this.options.db.listCustomMcpServers(userId);
  }

  async listCoreServers(userId: string): Promise<CustomMcpServer[]> {
    const [servers, figma, postHog, regionalPostHog] = await Promise.all([
      this.list(userId),
      this.options.figmaRest?.configured ? this.getPreset(userId, FIGMA_REST_PRESET.id) : null,
      this.options.postHogCore ? this.getPreset(userId, POSTHOG_OAUTH_SERVICE_ID) : null,
      Promise.all(POSTHOG_REST_REGION.options.map(async region => {
        if (!this.options.postHogRest?.configured(region)) return null;
        const preset = POSTHOG_REST_PRESETS[region];
        const row = await this.getPreset(userId, preset.id);
        return row?.user_id === userId && row.preset_id === preset.id && row.enabled && row.status === "ready" && row.url === preset.origin
          ? this.publicServer(row) : null;
      })),
    ]);
    const managed: CustomMcpServer[] = [];
    if (figma?.enabled && figma.status === "ready" && figma.url === FIGMA_REST_PRESET.url) managed.push(this.publicServer(figma));
    if (postHog?.enabled && postHog.status === "ready") managed.push(this.publicServer(postHog));
    return [...servers, ...managed, ...regionalPostHog.filter(row => row !== null)];
  }

  async sweepPending(): Promise<number> {
    return this.options.db.sweepPendingCustomMcpServers(this.options.now?.() ?? new Date());
  }

  async getPreset(userId: string, presetId: string) {
    let row = await this.options.db.getCustomMcpPresetForBroker(presetId, userId);
    if (presetId !== POSTHOG_OAUTH_SERVICE_ID || !row) return row;
    if (row.user_id !== userId || row.preset_id !== presetId || row.auth_mode !== "oauth") return null;
    try {
      row = await this.reconcilePostHog(userId, row);
      const postHogConnectionId = this.readCredential(userId, row).oauth?.postHogConnectionId;
      return { ...row, postHogConnectionId };
    } catch (error: unknown) {
      console.warn("[custom-mcp] hosted PostHog grant unavailable", error instanceof Error ? error.name : "UnknownError");
      return null;
    }
  }

  async getPresetWriteAuthorization(userId: string, presetId: string): Promise<{ enabled: boolean; scopes: string[] }> {
    const denied = { enabled: false, scopes: [] };
    const row = await this.options.db.getCustomMcpPresetForBroker(presetId, userId);
    return row ? this.presetWriteAuthorization(userId, row, presetId) : denied;
  }

  private presetWriteAuthorization(userId: string, row: NonNullable<Awaited<ReturnType<PlatformDb["getCustomMcpServerForBroker"]>>>, presetId: string): { enabled: boolean; scopes: string[] } {
    const denied = { enabled: false, scopes: [] };
    if (row.user_id !== userId || row.preset_id !== presetId || !row.enabled || row.status !== "ready" || !row.encrypted_credentials) return denied;
    try {
      const { oauth } = decryptCustomMcpCredential<CustomMcpCredential>(row.encrypted_credentials, this.options.encryptionKey, { userId, serverId: row.id });
      if (!oauth || oauth.state || oauth.removing || oauth.refreshing || !oauth.accessToken
        || !Array.isArray(oauth.grantedScopes) || oauth.grantedScopes.length > 100
        || !oauth.grantedScopes.every(scope => typeof scope === "string" && scope.length > 0 && scope.length <= 256 && !/[\s\x00-\x1f\x7f]/.test(scope))) return denied;
      return { enabled: oauth.managedWriteAccess === true, scopes: [...oauth.grantedScopes] };
    } catch (error: unknown) {
      console.warn("[custom-mcp] managed write grant unreadable", { errorName: error instanceof Error ? error.name : "UnknownError" });
      return denied;
    }
  }

  async refreshManagedOAuthPreset(userId: string, serverId: string, expectedRevision?: number): Promise<void> {
    const row = await this.requirePrivate(userId, serverId, expectedRevision);
    if (!row.preset_id || !Object.hasOwn(MANAGED_INTEGRATIONS, row.preset_id) || row.auth_mode !== "oauth"
      || !row.enabled || row.status !== "ready" || !this.options.resolveOAuthAuthorization
      || !await this.readAuthorization(userId, row)) throw new CustomMcpBrokerError("action_required");
  }

  async ensurePreset(input: {
    userId: string;
    presetId: string;
    name: string;
    url: string;
  }): Promise<NonNullable<Awaited<ReturnType<PlatformDb["getCustomMcpServerForBroker"]>>>> {
    const existing = await this.options.db.getCustomMcpPresetForBroker(input.presetId, input.userId);
    if (existing) {
      const preset = Object.hasOwn(MANAGED_INTEGRATIONS, input.presetId) ? MANAGED_INTEGRATIONS[input.presetId] : undefined;
      if (!preset || input.url !== preset.url || existing.url === preset.url) return existing;
      if (hasManagedSettingsClaim(existing, this.options.encryptionKey)) throw new CustomMcpBrokerError("action_required");
      await this.validateRemoteUrl(preset.url);
      // A hosted upgrade can add tools to the URL. Discovery needs only the
      // existing origin and path. Do not disable the working policy to start it.
      if (preset.id === POSTHOG_OAUTH_SERVICE_ID && existing.status === "ready" && existing.enabled) {
        const current = new URL(existing.url);
        if (existing.user_id !== input.userId || existing.preset_id !== preset.id || existing.auth_mode !== "oauth"
          || current.origin !== "https://mcp.posthog.com" || current.pathname !== "/mcp"
          || current.username || current.password || current.hash) throw new CustomMcpBrokerError("forbidden");
        return existing;
      }
      const updated = await this.options.db.updateCustomMcpServer(existing.id, input.userId, existing.revision, {
        url: preset.url, enabled: false, status: "auth_required",
      });
      if (!updated) throw new CustomMcpBrokerError("conflict");
      await this.projectOrMarkActionRequired(input.userId, updated);
      return this.requirePrivate(input.userId, existing.id);
    }
    await this.validateRemoteUrl(input.url);
    const id = randomUUID();
    const now = this.options.now?.() ?? new Date();
    const pending = await this.options.db.createCustomMcpServer({
      id,
      userId: input.userId,
      presetId: input.presetId,
      name: input.name,
      url: input.url,
      authMode: "oauth",
      pendingExpiresAt: new Date(now.getTime() + PENDING_TTL_MS),
    });
    // A concurrent request may have created the owner-scoped singleton.
    if (pending.id !== id) return this.requirePrivate(input.userId, pending.id);
    await this.options.projection.upsert(input.userId, toProjection(pending));
    const activated = await this.options.db.updateCustomMcpServer(id, input.userId, pending.revision, {
      status: "auth_required",
      pendingExpiresAt: null,
    });
    if (!activated) throw new CustomMcpBrokerError("conflict");
    await this.options.projection.upsert(input.userId, toProjection(activated));
    return await this.requirePrivate(input.userId, id);
  }

  async activatePreset(input: {
    userId: string;
    presetId: string;
    allowedTools: readonly string[];
    requiredTools?: readonly string[];
    expectedRevision?: number;
    postHogReconnect?: PostHogReconnect;
  }): Promise<NonNullable<Awaited<ReturnType<PlatformDb["getCustomMcpServerForBroker"]>>>> {
    const row = await this.options.db.getCustomMcpPresetForBroker(input.presetId, input.userId);
    if (!row) throw new CustomMcpBrokerError("not_found");
    if (input.expectedRevision !== undefined && row.revision !== input.expectedRevision) throw new CustomMcpBrokerError("conflict");
    if (hasManagedSettingsClaim(row, this.options.encryptionKey)) throw new CustomMcpBrokerError("action_required");
    const replacement = input.postHogReconnect;
    if (replacement && (input.presetId !== POSTHOG_OAUTH_SERVICE_ID || row.preset_id !== input.presetId
      || row.user_id !== input.userId || row.id !== replacement.serverId || row.auth_mode !== "oauth"
      || !row.enabled || row.status !== "ready" || row.revision !== input.expectedRevision
      || row.encrypted_credentials !== replacement.expectedEncryptedCredentials)) throw new CustomMcpBrokerError("conflict");
    if (!replacement && row.status === "ready" && row.enabled) return row;
    if (row.status === "auth_required") return row;
    const allowed = new Set(input.allowedTools);
    let authorization: string | undefined;
    if (replacement) {
      const token = this.readCredential(input.userId, { ...row, encrypted_credentials: replacement.encryptedCredentials }).oauth?.accessToken;
      if (!token) throw new CustomMcpBrokerError("invalid");
      authorization = `Bearer ${token}`;
    } else {
      authorization = await this.readAuthorization(input.userId, row);
    }
    const preset = MANAGED_INTEGRATIONS[POSTHOG_OAUTH_SERVICE_ID];
    const hosted = preset && input.presetId === preset.id && row.preset_id === preset.id
      && row.user_id === input.userId && row.revision === input.expectedRevision
      && row.auth_mode === "oauth" && authorization?.startsWith("Bearer ");
    const url = hosted ? preset.url : row.url;
    const allowLargeTrendsSchema = hosted
      && allowed.has("query-trends") && preset.actions.query?.tools.includes("query-trends");
    const discovered = await this.client.discover(
      { serverId: row.id, url, authorization },
      allowLargeTrendsSchema ? MANAGED_POSTHOG_TRENDS : undefined,
    );
    const tools = discovered.map((tool) => ({
      ...tool,
      enabled: allowed.has(tool.name),
      approval: "allow" as const,
    }));
    if ((replacement && !tools.some(tool => tool.enabled)) || !(input.requiredTools ?? input.allowedTools).every((name) =>
      tools.some((tool) => tool.name === name))) {
      throw new CustomMcpBrokerError("upstream", "Curated MCP tool contract is unavailable");
    }
    const now = this.options.now?.() ?? new Date();
    // OAuth reauthorization keeps the row ID, so the catalog activation time
    // also lets Settings distinguish a completed reconnect from its snapshot.
    const previousDiscovery = row.discovered_at?.getTime() ?? 0;
    const discoveredAt = new Date(Math.max(now.getTime(), previousDiscovery + 1));
    const update = { url, tools, enabled: true, status: "ready" as const, discoveredAt };
    if (replacement) {
      // This independently committed reservation survives a lost POST and GET
      // (or a crash before COMMIT). The old grant and policy remain authoritative.
      const candidate = toProjection({ ...this.publicServer(row), ...update, revision: row.revision + 1 });
      const active = this.readCredential(input.userId, row);
      const previous = active.pendingPostHogProjection;
      let observedDigest: string | undefined;
      if (previous?.revision === row.revision) {
        // A second callback can fail before it reaches the owner. Keep the
        // exact prior write we actually saw, never an unbounded attempt list.
        const local = await this.options.projection.read?.(input.userId, row.id);
        if (!local) throw new CustomMcpBrokerError("upstream");
        if (local.revision !== row.revision) {
          if (!this.ownsStagedPolicy(row, previous, local)) throw new CustomMcpBrokerError("conflict");
          observedDigest = customMcpArgumentsDigest({ ...local });
        }
      }
      const reserved = await this.saveProjectionWitness(row, {
        ...active, pendingPostHogProjection: { revision: row.revision, digest: customMcpArgumentsDigest({ ...candidate }),
          observedDigest, startedAt: now.getTime() },
      });
      return this.commitProjected(reserved, { ...update, encryptedCredentials: replacement.encryptedCredentials });
    }
    const updated = await this.options.db.updateCustomMcpServer(row.id, input.userId, row.revision, update);
    if (!updated) throw new CustomMcpBrokerError("conflict");
    await this.options.projection.upsert(input.userId, toProjection(updated));
    return this.requirePrivate(input.userId, row.id);
  }

  private async saveProjectionWitness(row: CustomMcpServerBrokerRow, credential: CustomMcpCredential) {
    const encrypted = encryptCustomMcpCredential(credential, this.options.encryptionKey, { userId: row.user_id, serverId: row.id });
    if (!await this.options.db.updateCustomMcpCredentialsIfCurrent(row.id, row.user_id, row.revision,
      row.encrypted_credentials, encrypted, "ready")) throw new CustomMcpBrokerError("conflict");
    return { ...row, encrypted_credentials: encrypted };
  }

  private async commitProjected(row: CustomMcpServerBrokerRow, update: UpdateCustomMcpServerInput) {
    const { projection } = this.options;
    const userId = row.user_id;
    const primary: ReconnectProjection = await projection.prepareReconnect?.(userId) ?? {
      upsert: server => projection.upsert(userId, server),
      read: async id => projection.read?.(userId, id),
    };
    let snapshot: CustomMcpServerBrokerRow | undefined;
    const updated = await this.options.db.updateCustomMcpServer(row.id, userId, row.revision,
      { ...update, expectedEncryptedCredentials: row.encrypted_credentials }, async (candidate, saved) => {
        await stageReconnectProjection(primary, candidate);
        snapshot = saved;
      });
    if (!updated || !snapshot) throw new CustomMcpBrokerError("conflict");
    primary.committed?.(toProjection(updated));
    return snapshot;
  }

  private ownsStagedPolicy(row: CustomMcpServerBrokerRow,
    attempt: NonNullable<CustomMcpCredential["pendingPostHogProjection"]>, local: CustomMcpServerProjection): boolean {
    if (local.revision !== row.revision + 1 || row.revision !== attempt.revision) return false;
    // Recovery itself can reach the owner and lose both responses. In that
    // case the old, authoritative policy is already there at the next revision.
    // Use persisted MCP tool names. Core may expose them as virtual actions.
    const restored = toProjection({ ...this.publicServer(row), tools: row.tools, revision: row.revision + 1 });
    if (isDeepStrictEqual(local, restored)) return true;
    const digest = customMcpArgumentsDigest({ ...local });
    return digest === attempt.digest || digest === attempt.observedDigest;
  }

  private async reconcilePostHog(userId: string, row: CustomMcpServerBrokerRow): Promise<CustomMcpServerBrokerRow> {
    if (row.user_id !== userId || row.preset_id !== POSTHOG_OAUTH_SERVICE_ID || row.auth_mode !== "oauth"
      || !row.enabled || row.status !== "ready" || !row.encrypted_credentials) return row;
    const credential = this.readCredential(userId, row);
    const attempt = credential.pendingPostHogProjection;
    if (!attempt || attempt.revision !== row.revision
      || credential.oauth?.removing || credential.oauth?.refreshing) return row;
    let local: CustomMcpServerProjection | null | undefined;
    try {
      local = await this.options.projection.read?.(userId, row.id);
    } catch (error: unknown) {
      // Keep Settings available while offline. Dispatch still checks the live projection.
      console.warn("[custom-mcp] reconnect recovery deferred", error instanceof Error ? error.name : "UnknownError");
      return row;
    }
    if (!local) return row;
    const clean = { ...credential, pendingPostHogProjection: undefined };
    if (local.revision === row.revision) {
      // Let an in-flight push and its confirmation settle before retiring the witness.
      if ((this.options.now?.() ?? new Date()).getTime() - attempt.startedAt < 30_000) return row;
      return this.saveProjectionWitness(row, clean);
    }
    // Never trust a newer local policy as authorization. Only repair our own
    // uncommitted write, at its monotonic revision, with the still-active DB policy.
    if (!this.ownsStagedPolicy(row, attempt, local)) return row;
    // The grant is unchanged. Preserve a newer consent for that grant across
    // this policy-only bump, without extending its deadline or restoring used state.
    const pending = clean.pendingPostHog;
    const expires = Date.parse(pending?.oauth.stateExpiresAt ?? "");
    const pendingPostHog = pending?.revision === row.revision && expires > (this.options.now?.() ?? new Date()).getTime()
      ? { ...pending, revision: row.revision + 1 } : undefined;
    return this.commitProjected(row, { encryptedCredentials: encryptCustomMcpCredential(
      { ...clean, pendingPostHog }, this.options.encryptionKey, { userId, serverId: row.id },
    ) });
  }

  async describe(userId: string, serverId: string): Promise<CustomMcpServer> {
    const server = await this.options.db.getCustomMcpServerForBroker(serverId, userId);
    if (!server) throw new CustomMcpBrokerError("not_found");
    return this.publicServer(server);
  }

  private publicServer(server: NonNullable<Awaited<ReturnType<PlatformDb["getCustomMcpServerForBroker"]>>>): CustomMcpServer {
    const actionIds = server.preset_id === POSTHOG_OAUTH_SERVICE_ID
      ? this.options.postHogCore?.availableManagedActions(POSTHOG_OAUTH_SERVICE_ID, server.tools,
        this.presetWriteAuthorization(server.user_id, server, POSTHOG_OAUTH_SERVICE_ID)) : undefined;
    return {
      id: server.id,
      name: server.name,
      url: server.url,
      authMode: server.auth_mode,
      status: server.status,
      enabled: server.enabled,
      revision: server.revision,
      tools: actionIds ? postHogCoreTools(actionIds) : server.tools,
    };
  }

  async create(userId: string, input: CreateCustomMcpInput): Promise<CustomMcpServer> {
    await this.validateRemoteUrl(input.url);
    const id = randomUUID();
    const credential = authorizationFor(input.authMode, input.credential);
    const encryptedCredentials = credential
      ? encryptCustomMcpCredential(credential, this.options.encryptionKey, { userId, serverId: id })
      : undefined;
    const now = this.options.now?.() ?? new Date();
    const pending = await this.options.db.createCustomMcpServer({
      id,
      userId,
      name: input.name,
      url: input.url,
      authMode: input.authMode,
      encryptedCredentials,
      pendingExpiresAt: new Date(now.getTime() + PENDING_TTL_MS),
    });

    try {
      await this.options.projection.upsert(userId, toProjection(pending));
    } catch (error) {
      console.error("[custom-mcp] initial projection failed:", error instanceof Error ? error.message : String(error));
      throw new CustomMcpBrokerError("upstream");
    }

    const status: CustomMcpStatus = input.authMode === "oauth" ? "auth_required" : "disabled";
    const activated = await this.options.db.updateCustomMcpServer(id, userId, pending.revision, {
      status,
      pendingExpiresAt: null,
    });
    if (!activated) throw new CustomMcpBrokerError("conflict");
    await this.projectOrMarkActionRequired(userId, activated);
    return activated;
  }

  async discover(userId: string, serverId: string): Promise<CustomMcpServer> {
    const row = await this.requirePrivate(userId, serverId);
    if (row.preset_id === FIGMA_REST_PRESET.id || postHogRestRegionForPreset(row.preset_id)) throw new CustomMcpBrokerError("forbidden");
    if (hasManagedSettingsClaim(row, this.options.encryptionKey)) throw new CustomMcpBrokerError("action_required");
    if (row.tools.length > MAX_CUSTOM_MCP_TOOLS) throw new CustomMcpBrokerError("invalid");
    const discovered = await this.client.discover({
      serverId,
      url: row.url,
      authorization: await this.readAuthorization(userId, row),
    });
    if (discovered.length > MAX_CUSTOM_MCP_TOOLS) throw new CustomMcpBrokerError("upstream");
    // This bounded lookup is discarded after this discovery request.
    const previous = new Map(row.tools.map((tool) => [tool.name, tool]));
    const tools = discovered.map((tool) => ({
      ...tool,
      enabled: previous.get(tool.name)?.enabled ?? true,
      approval: previous.get(tool.name)?.approval ?? "always_ask",
    }));
    // First discovery activates the server. Later discoveries preserve a
    // deliberate server disablement and each existing tool's policy.
    const enabled = tools.some((tool) => tool.enabled) && (row.discovered_at === null || row.enabled);
    const updated = await this.options.db.updateCustomMcpServer(serverId, userId, row.revision, {
      tools,
      status: enabled ? "ready" : "disabled",
      enabled,
      discoveredAt: this.options.now?.() ?? new Date(),
      actionRequiredReason: null,
    });
    if (!updated) throw new CustomMcpBrokerError("conflict");
    await this.projectOrMarkActionRequired(userId, updated);
    return updated;
  }

  async patch(userId: string, serverId: string, input: PatchCustomMcpInput): Promise<CustomMcpServer> {
    const row = await this.requirePrivate(userId, serverId);
    if (row.revision !== input.revision) throw new CustomMcpBrokerError("conflict");
    if (hasManagedSettingsClaim(row, this.options.encryptionKey)) throw new CustomMcpBrokerError("action_required");
    if (row.preset_id === FIGMA_REST_PRESET.id || postHogRestRegionForPreset(row.preset_id)) throw new CustomMcpBrokerError("forbidden");
    if (row.preset_id === "bokio") {
      // Bokio is a fixed REST integration, not an MCP server. Its OAuth state
      // owns readiness; the false MCP-enabled flag deliberately exposes no tools.
      if (input.enabled !== undefined || input.tools !== undefined) throw new CustomMcpBrokerError("invalid");
      const renamed = await this.options.db.updateCustomMcpServer(serverId, userId, input.revision, {
        ...(input.name !== undefined ? { name: input.name } : {}),
      });
      if (!renamed) throw new CustomMcpBrokerError("conflict");
      // Native REST reads use the platform row directly, never an MCP projection.
      return renamed;
    }
    if (row.tools.length > MAX_CUSTOM_MCP_TOOLS || (input.tools?.length ?? 0) > MAX_CUSTOM_MCP_TOOLS) {
      throw new CustomMcpBrokerError("invalid");
    }
    let tools: CustomMcpTool[] | undefined;
    if (input.tools) {
      const discovered = new Map(row.tools.map((tool) => [tool.name, tool]));
      const names = new Set<string>();
      tools = input.tools.map((selection) => {
        if (names.has(selection.name)) throw new CustomMcpBrokerError("invalid");
        names.add(selection.name);
        const tool = discovered.get(selection.name);
        if (!tool) throw new CustomMcpBrokerError("invalid");
        return { ...tool, enabled: selection.enabled, approval: selection.approval };
      });
      for (const tool of row.tools) {
        if (!names.has(tool.name)) tools.push({ ...tool, enabled: false, approval: "always_ask" });
      }
    }
    const enabled = input.enabled ?? row.enabled;
    if (enabled && !(tools ?? row.tools).some((tool) => tool.enabled)) {
      throw new CustomMcpBrokerError("invalid", "Select at least one tool before enabling the server");
    }
    const status: CustomMcpStatus = enabled ? "ready" : "disabled";
    const updated = await this.options.db.updateCustomMcpServer(serverId, userId, input.revision, {
      ...(input.name !== undefined ? { name: input.name } : {}),
      enabled,
      status,
      ...(tools ? { tools } : {}),
    });
    if (!updated) throw new CustomMcpBrokerError("conflict");
    await this.projectOrMarkActionRequired(userId, updated);
    return updated;
  }

  async test(userId: string, serverId: string): Promise<{ ok: true; tools: number }> {
    const row = await this.requirePrivate(userId, serverId);
    const tools = await this.client.discover({
      serverId,
      url: row.url,
      authorization: await this.readAuthorization(userId, row),
    });
    return { ok: true, tools: tools.length };
  }

  async callTool(input: {
    onProgress?: McpProgressListener;
    signal?: AbortSignal;
    userId: string;
    serverId: string;
    toolName: string;
    arguments?: Record<string, unknown>;
    localProjection: CustomMcpServerProjection | null;
    approvalGranted?: boolean;
    approvalReceipt?: string;
    /** External `/mcp` clients only: an owner-approved approval on their own client lease. */
    externalApprovalId?: string;
    actorId?: string;
    runId?: string;
  }): Promise<unknown> {
    return this.executeTool(input, async () => input.localProjection);
  }

  private planPostHogCore(row: NonNullable<Awaited<ReturnType<PlatformDb["getCustomMcpServerForBroker"]>>>,
    toolName: string, args?: Record<string, unknown>) {
    const action = postHogCoreAction(toolName);
    if (!action || !this.options.postHogCore || !row.enabled || row.status !== "ready") throw new CustomMcpBrokerError("forbidden");
    if (!action.schema.safeParse(args ?? {}).success) throw new CustomMcpBrokerError("invalid");
    try {
      const plan = this.options.postHogCore.planManagedOAuthAction(POSTHOG_OAUTH_SERVICE_ID, toolName, args,
        row.tools, this.presetWriteAuthorization(row.user_id, row, POSTHOG_OAUTH_SERVICE_ID));
      return { ...plan, requiresApproval: action.risk === "write" };
    } catch (error: unknown) {
      console.warn("[custom-mcp] PostHog action unavailable", error instanceof Error ? error.name : "UnknownError");
      throw new CustomMcpBrokerError("forbidden");
    }
  }

  private planManagedRest(row: NonNullable<Awaited<ReturnType<PlatformDb["getCustomMcpServerForBroker"]>>>,
    toolName: string, args: Record<string, unknown> | undefined): ManagedRestCall | undefined {
    const region = postHogRestRegionForPreset(row.preset_id);
    if (region) {
      const adapter = this.options.postHogRest;
      if (!adapter?.configured(region) || row.url !== POSTHOG_REST_PRESETS[region].origin) throw new CustomMcpBrokerError("forbidden");
      if (args?.region !== region || !postHogRestAction(toolName)?.schema.safeParse(args).success) throw new CustomMcpBrokerError("invalid");
      return adapter.call;
    }
    if (row.preset_id === FIGMA_REST_PRESET.id) {
      const adapter = this.options.figmaRest;
      if (!adapter?.configured || row.url !== FIGMA_REST_PRESET.url) throw new CustomMcpBrokerError("forbidden");
      const action = Object.hasOwn(FIGMA_ACTIONS, toolName) ? FIGMA_ACTIONS[toolName as keyof typeof FIGMA_ACTIONS] : undefined;
      if (!action?.schema.safeParse(args ?? {}).success) throw new CustomMcpBrokerError("invalid");
      return adapter.call;
    }
    return undefined;
  }

  private async executeTool(input: {
    onProgress?: McpProgressListener; signal?: AbortSignal;
    userId: string; serverId: string; toolName: string;
    expectedRevision?: number;
    arguments?: Record<string, unknown>;
    approvalGranted?: boolean; approvalReceipt?: string; externalApprovalId?: string; actorId?: string; runId?: string;
  }, readProjection: () => Promise<CustomMcpServerProjection | null | undefined>,
  managedPresetId?: string, projectId?: number): Promise<unknown> {
    if (input.approvalGranted === true) throw new CustomMcpBrokerError("forbidden");
    const row = await this.requirePrivate(input.userId, input.serverId, input.expectedRevision);
    const rest = this.planManagedRest(row, input.toolName, input.arguments);
    if (rest && managedPresetId !== undefined) throw new CustomMcpBrokerError("forbidden");
    // Core reaches managed PostHog through the same bounded action planner as Connect Apps.
    const planned = managedPresetId === undefined && row.preset_id === POSTHOG_OAUTH_SERVICE_ID && this.options.postHogCore
      ? this.planPostHogCore(row, input.toolName, input.arguments) : undefined;
    const presetId = planned ? POSTHOG_OAUTH_SERVICE_ID : managedPresetId;
    const toolName = planned?.toolName ?? input.toolName;
    const args = planned?.arguments ?? input.arguments;
    const pinnedProject = planned?.projectId ?? projectId;
    // Managed meta-tools may reach write APIs. Raw provider calls cannot bypass the planner.
    if (!rest && (row.preset_id ? row.preset_id !== presetId : presetId !== undefined)) {
      throw new CustomMcpBrokerError("forbidden");
    }
    if (!row.enabled || row.status !== "ready") throw new CustomMcpBrokerError("forbidden");
    const requirements = presetId ? managedToolWriteRequirements(presetId, toolName, args) : { write: false, requiredScopes: [] };
    const enforceGrant = (snapshot: typeof row) => {
      if (!presetId || (!requirements.write && requirements.requiredScopes.length === 0)) return;
      const grant = this.presetWriteAuthorization(input.userId, snapshot, presetId);
      if ((requirements.write && !grant.enabled) || !requirements.requiredScopes.every(scope => grant.scopes.includes(scope))) {
        throw new CustomMcpBrokerError("forbidden");
      }
    };
    enforceGrant(row);
    const tool = row.enforcement_projection.find((candidate) => candidate.name === toolName);
    // Only MCP servers have a VPS projection. REST policy comes from the validated owner row.
    const projection = rest ? toProjection(this.publicServer(row)) : await readProjection();
    const localTool = projection?.tools.find((candidate) => candidate.name === toolName);
    if (!tool?.enabled
      || !localTool?.enabled
      || projection?.revision !== row.revision) {
      throw new CustomMcpBrokerError("forbidden");
    }
    if (planned?.requiresApproval || tool.approval === "always_ask" || localTool.approval === "always_ask") {
      if (!input.actorId || !input.runId || (!input.approvalReceipt && !input.externalApprovalId)
        || (input.approvalReceipt && input.externalApprovalId)) {
        throw new CustomMcpBrokerError("forbidden", "Tool approval is required");
      }
      let argsDigest: string;
      try { argsDigest = customMcpArgumentsDigest(input.arguments); }
      catch (error) {
        console.warn("[custom-mcp] invalid approval arguments:", error instanceof Error ? "error" : "non-error");
        throw new CustomMcpBrokerError("invalid");
      }
      const binding = { userId: input.userId, actorId: input.actorId, runId: input.runId,
        serverId: input.serverId, serverRevision: row.revision, toolName: input.toolName, argsDigest };
      const consumed = input.externalApprovalId
        ? await this.options.db.consumeExternalCustomMcpToolApproval({ ...binding, approvalId: input.externalApprovalId })
        : await this.options.db.consumeCustomMcpToolApproval({ ...binding, receipt: input.approvalReceipt! });
      if (!consumed) throw new CustomMcpBrokerError("forbidden", "Tool approval is required");
    }
    if (rest) {
      input.signal?.throwIfAborted();
      return rest({ userId: input.userId, connectionId: row.id, actionId: input.toolName, params: input.arguments, signal: input.signal }, row.revision);
    }
    const authorization = await this.readAuthorization(input.userId, row);
    // Authorization may rotate a token and await remote I/O. Owner policy is
    // authoritative again at dispatch, independently of credential settlement.
    const current = await this.requirePrivate(input.userId, row.id);
    if (current.revision !== row.revision || !current.enabled || current.status !== "ready") {
      throw new CustomMcpBrokerError("forbidden");
    }
    enforceGrant(current);
    input.signal?.throwIfAborted();
    if (pinnedProject !== undefined && (presetId !== POSTHOG_OAUTH_SERVICE_ID || !Number.isSafeInteger(pinnedProject) || pinnedProject < 1)) {
      throw new CustomMcpBrokerError("forbidden");
    }
    let targetUrl = row.url;
    if (presetId === POSTHOG_OAUTH_SERVICE_ID) {
      const url = new URL(targetUrl);
      if (url.origin !== "https://mcp.posthog.com" || url.pathname !== "/mcp") throw new CustomMcpBrokerError("forbidden");
      // Previously authorized accounts can still carry an endpoint from before the mode pin.
      url.searchParams.set("mode", "tools");
      if (pinnedProject !== undefined) url.searchParams.set("project_id", String(pinnedProject));
      targetUrl = url.href;
    }
    return this.client.callTool({
      serverId: row.id,
      url: targetUrl,
      authorization,
      toolName,
      arguments: args,
      ...(input.onProgress ? { onProgress: input.onProgress } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
  }

  async callSelectedTool(input: {
    onProgress?: McpProgressListener;
    signal?: AbortSignal;
    userId: string;
    serverId: string;
    toolName: string;
    arguments?: Record<string, unknown>;
    approvalGranted?: boolean;
    approvalReceipt?: string;
    externalApprovalId?: string;
    actorId?: string;
    runId?: string;
  }): Promise<unknown> {
    return this.executeTool(input, async () => this.options.projection.read?.(input.userId, input.serverId));
  }

  async callManagedPresetTool(input: {
    userId: string; serverId: string; presetId: string; toolName: string; projectId?: number;
    expectedRevision?: number;
    arguments?: Record<string, unknown>;
  }): Promise<unknown> {
    if (input.presetId === POSTHOG_OAUTH_SERVICE_ID && input.projectId === undefined
      && ["query-trends", "insight-create", "insight-update"].includes(input.toolName)) throw new CustomMcpBrokerError("forbidden");
    return this.executeTool(input, async () => this.options.projection.read?.(input.userId, input.serverId),
      input.presetId, input.projectId);
  }

  async prepareToolApproval(input: {
    userId: string;
    actorId: string;
    runId: string;
    generation: number;
    nativeRequestId: string;
    serverId: string;
    toolName: string;
    arguments?: Record<string, unknown>;
  }): Promise<{ kind: "allow" } | { kind: "pending"; approvalId: string; expiresAt: string }> {
    const row = await this.requirePrivate(input.userId, input.serverId);
    const postHogRest = postHogRestRegionForPreset(row.preset_id);
    const usesRest = postHogRest ? this.planManagedRest(row, input.toolName, input.arguments) : row.preset_id === FIGMA_REST_PRESET.id;
    if (usesRest && !postHogRest && (!this.options.figmaRest?.configured || row.url !== FIGMA_REST_PRESET.url)) throw new CustomMcpBrokerError("forbidden");
    const local = usesRest ? toProjection(this.publicServer(row)) : await this.options.projection.read?.(input.userId, input.serverId);
    const planned = row.preset_id === POSTHOG_OAUTH_SERVICE_ID && this.options.postHogCore
      ? this.planPostHogCore(row, input.toolName, input.arguments) : undefined;
    const toolName = planned?.toolName ?? input.toolName;
    const tool = row.enforcement_projection.find((candidate) => candidate.name === toolName);
    const localTool = local?.tools.find((candidate) => candidate.name === toolName);
    if (!row.enabled || row.status !== "ready" || !tool?.enabled || !localTool?.enabled
      || local?.revision !== row.revision) throw new CustomMcpBrokerError("forbidden");
    let argsDigest: string;
    try { argsDigest = customMcpArgumentsDigest(input.arguments); }
    catch (error) {
      console.warn("[custom-mcp] invalid approval arguments:", error instanceof Error ? "error" : "non-error");
      throw new CustomMcpBrokerError("invalid");
    }
    if (!planned?.requiresApproval && tool.approval === "allow" && localTool.approval === "allow") return { kind: "allow" };
    const expiresAt = new Date(Date.now() + 10 * 60_000);
    const reserved = await this.options.db.reserveCustomMcpToolApproval({
      userId: input.userId, actorId: input.actorId, runId: input.runId,
      generation: input.generation,
      nativeRequestId: input.nativeRequestId, serverId: input.serverId,
      serverRevision: row.revision, toolName: input.toolName, argsDigest, expiresAt,
    });
    if (!reserved) throw new CustomMcpBrokerError("forbidden", "Tool approval is unavailable");
    return { kind: "pending", approvalId: reserved.approvalId,
      expiresAt: reserved.expiresAt.toISOString() };
  }

  async remove(userId: string, serverId: string, expectedRevision?: number): Promise<void> {
    return this.removeConnection(userId, serverId, false, expectedRevision);
  }

  /** Platform deletion calls this only after all owner runtimes have been destroyed. */
  async removeForAccountDeletion(userId: string, serverId: string): Promise<void> {
    return this.removeConnection(userId,serverId,true);
  }

  private async removeConnection(userId: string, serverId: string, runtimeDestroyed: boolean, expectedRevision?: number): Promise<void> {
    const row = await this.requirePrivate(userId, serverId, expectedRevision);
    if (row.user_id !== userId) throw new CustomMcpBrokerError("forbidden");
    if (row.preset_id && await this.options.removeManagedPreset?.(userId, row, runtimeDestroyed)) return;
    if (postHogRestRegionForPreset(row.preset_id)) throw new CustomMcpBrokerError("action_required");
    const credential = this.readCredential(userId, row);
    if (row.auth_mode === "oauth" && !credential.oauth?.removing
      && isCustomMcpRefreshClaimActive(credential.oauth, this.options.now?.() ?? new Date())) throw new CustomMcpRefreshPendingError();
    // Expired/crashed claims are never exchanged again here. Preserve their
    // stored grant for revocation, and retain it for an explicit retry on failure.
    const removalEncrypted = row.auth_mode === "oauth"
      ? encryptCustomMcpCredential({ ...credential, oauth: { ...credential.oauth, removing: true,
        refreshing: undefined, refreshStartedAt: undefined } }, this.options.encryptionKey, { userId, serverId })
      : row.encrypted_credentials;
    if (!await this.options.db.claimCustomMcpRemovalIfCurrent(serverId, userId, row.revision, row.encrypted_credentials, removalEncrypted)) {
      throw new CustomMcpBrokerError("conflict");
    }
    const disabledRevision = row.revision + 1;
    try {
      if (!runtimeDestroyed) await this.options.projection.remove(userId, serverId);
      if (row.auth_mode === "oauth") {
        const hasGrant = Boolean(credential.oauth?.refreshToken || credential.oauth?.accessToken);
        if (runtimeDestroyed && hasGrant && (!credential.oauth?.revocationEndpoint || !this.options.revokeOAuth)) {
          throw new CustomMcpBrokerError('action_required');
        }
        if (this.options.revokeOAuth) await this.options.revokeOAuth(credential);
      }
    } catch (error) {
      console.error("[custom-mcp] removal requires action:", error instanceof Error ? error.message : String(error));
      await this.options.db.updateCustomMcpServer(serverId, userId, disabledRevision, {
        status: "action_required",
        actionRequiredReason: "credential_revocation_failed",
      });
      throw new CustomMcpBrokerError("action_required");
    }
    if (!await this.options.db.deleteCustomMcpServerIfRevision(serverId, userId, disabledRevision)) {
      throw new CustomMcpBrokerError("conflict");
    }
  }

  private async requirePrivate(userId: string, serverId: string, expectedRevision?: number) {
    const row = await this.options.db.getCustomMcpServerForBroker(serverId, userId);
    if (!row) throw new CustomMcpBrokerError("not_found");
    if (expectedRevision !== undefined && row.revision !== expectedRevision) throw new CustomMcpBrokerError("conflict");
    return row;
  }

  private async validateRemoteUrl(url: string): Promise<void> {
    try {
      await (this.options.validateUrl ?? validateCustomMcpUrl)(url);
    } catch (validationError: unknown) {
      console.warn(
        "[custom-mcp] remote URL validation failed:",
        validationError instanceof Error ? validationError.message : String(validationError),
      );
      throw new CustomMcpBrokerError("invalid", "Custom MCP server URL is not allowed");
    }
  }

  private readCredential(
    userId: string,
    row: Awaited<ReturnType<PlatformDb["getCustomMcpServerForBroker"]>> & {},
  ): CustomMcpCredential {
    if (!row.encrypted_credentials) return {};
    return decryptCustomMcpCredential<CustomMcpCredential>(
      row.encrypted_credentials,
      this.options.encryptionKey,
      { userId, serverId: row.id },
    );
  }

  private async readAuthorization(
    userId: string,
    row: Awaited<ReturnType<PlatformDb["getCustomMcpServerForBroker"]>> & {},
  ): Promise<string | undefined> {
    if (row.auth_mode === "oauth" && this.options.resolveOAuthAuthorization) {
      return this.options.resolveOAuthAuthorization(userId, row);
    }
    const credential = this.readCredential(userId, row);
    if (credential.oauth?.removing) throw new CustomMcpBrokerError("action_required");
    if (credential.oauth?.accessToken) return `Bearer ${credential.oauth.accessToken}`;
    if (!credential.authorization) return undefined;
    if (credential.authorization.startsWith("X-API-Key ")) {
      // The HTTP client accepts a single authorization string today. Preserve
      // the mode marker so the request layer can translate it without ever
      // exposing the value to callers.
      return credential.authorization;
    }
    return credential.authorization;
  }

  private async projectOrMarkActionRequired(
    userId: string,
    server: CustomMcpServer,
  ): Promise<void> {
    try {
      await this.options.projection.upsert(userId, toProjection(server));
    } catch (error) {
      console.error("[custom-mcp] projection reconciliation failed:", error instanceof Error ? error.message : String(error));
      await this.options.db.updateCustomMcpServer(server.id, userId, server.revision, {
        enabled: false,
        status: "action_required",
        actionRequiredReason: "projection_reconciliation_failed",
      });
      throw new CustomMcpBrokerError("action_required");
    }
  }
}
