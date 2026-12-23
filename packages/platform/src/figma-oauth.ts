import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod/v4";
import { FIGMA_ACTIONS, FIGMA_DISCONNECT_REQUIRED, FIGMA_REST_PRESET, FIGMA_SCOPES } from "@matrix-os/contracts/figma-integration";
import type { BokioCredentialCrypto, BokioCredentialRow, BokioCredentialStore } from "./bokio-oauth.js";
import { FigmaConnectionError, requestFigma } from "./figma-rest.js";

const token = z.string().min(1).max(8192).regex(/^[^\s\x00-\x1f\x7f]+$/);
const figmaUserId = z.string().regex(/^[0-9]{1,32}$/);
const labelSchema = z.string().trim().min(1).max(100);
const scopes = z.array(z.enum(FIGMA_SCOPES)).max(FIGMA_SCOPES.length);
const grantSchema = z.strictObject({ accessToken: token, refreshToken: token, expiresAt: z.number().int(), scopes });
const credentialSchema = z.strictObject({
  kind: z.literal("figma_rest"),
  providerUserId: figmaUserId.optional(),
  pending: z.strictObject({ state: token, verifier: token, expiresAt: z.number().int(), label: labelSchema.optional() }).optional(),
  grant: grantSchema.optional(),
  lockedUntil: z.number().int().optional(),
});
const stateSchema = z.strictObject({
  kind: z.literal("figma_rest"), userId: z.uuid(), serverId: z.uuid(), nonce: token,
});
const providerToken = z.object({
  user_id_string: figmaUserId.optional(),
  access_token: token, refresh_token: token.optional(), token_type: z.string().regex(/^bearer$/i),
  expires_in: z.number().int().positive().max(365 * 24 * 60 * 60), scope: z.string().max(1024).optional(),
});
const ATTEMPT_TTL_MS = 10 * 60 * 1000;
const LOCK_TTL_MS = 30_000;
type Credential = z.infer<typeof credentialSchema>;
type FigmaTool = { name: string; description: string; inputSchema: Record<string, unknown>; enabled: boolean; approval: "allow" | "always_ask" };
type FigmaRow = BokioCredentialRow & { name: string; discovered_at: Date | string | null };
type UpdateCredential = Parameters<BokioCredentialStore["updateCustomMcpServer"]>[3] & {
  tools?: FigmaTool[];
  name?: string;
  discoveredAt?: Date;
  expectedEncryptedCredentials?: string | null;
};
export type FigmaCredentialStore = Omit<BokioCredentialStore, "updateCustomMcpServer" | "getCustomMcpServerForBroker" | "getCustomMcpPresetForBroker"> & {
  getCustomMcpServerForBroker(id: string, userId: string): Promise<FigmaRow | null>;
  getCustomMcpPresetForBroker(presetId: string, userId: string): Promise<FigmaRow | null>;
  updateCustomMcpServer(id: string, userId: string, revision: number, update: UpdateCredential): Promise<{ id: string; revision: number } | null>;
  updateCustomMcpCredentialsIfCurrent(id: string, userId: string, revision: number,
    expectedEncrypted: string | null, encryptedCredentials: string, status: "ready"): Promise<boolean>;
};

export function createFigmaOAuthManager(options: {
  db: FigmaCredentialStore;
  encryptionKey: Buffer;
  credentialCrypto: BokioCredentialCrypto;
  clientId?: string;
  clientSecret?: string;
  redirectUri: string;
  fetcher?: typeof fetch;
  now?: () => Date;
}) {
  const { db, encryptionKey, credentialCrypto, clientId, clientSecret } = options;
  const configured = Boolean(clientId && clientSecret);
  const redirect = new URL(options.redirectUri);
  if (configured && (redirect.protocol !== "https:" || redirect.username || redirect.password || redirect.hash || redirect.search
    || !token.safeParse(clientId).success || !token.safeParse(clientSecret).success || encryptionKey.length !== 32)) {
    throw new FigmaConnectionError("invalid");
  }
  const now = () => options.now?.().getTime() ?? Date.now();
  function requireConfigured() {
    if (!configured) throw new FigmaConnectionError("unavailable");
  }
  function decrypt(row: BokioCredentialRow): Credential {
    const binding = { userId: row.user_id, serverId: row.id };
    return row.encrypted_credentials
      ? credentialSchema.parse(credentialCrypto.decryptCustomMcpCredential(row.encrypted_credentials, encryptionKey, binding))
      : { kind: "figma_rest" };
  }
  async function requireRow(userId: string, serverId: string) {
    const row = await db.getCustomMcpServerForBroker(serverId, userId);
    if (!row || row.id !== serverId || row.user_id !== userId || row.preset_id !== FIGMA_REST_PRESET.id || row.auth_mode !== "oauth" || row.url !== FIGMA_REST_PRESET.url) {
      throw new FigmaConnectionError("unavailable");
    }
    return row;
  }
  function requireReconnectIdentity(row: FigmaRow, credential: Credential) {
    if (!credential.providerUserId && (credential.grant || row.discovered_at)) {
      throw new FigmaConnectionError(FIGMA_DISCONNECT_REQUIRED);
    }
  }
  function encrypt(row: FigmaRow, credential: Credential) {
    const binding = { userId: row.user_id, serverId: row.id };
    return credentialCrypto.encryptCustomMcpCredential(credential, encryptionKey, binding);
  }
  async function persist(row: FigmaRow, credential: Credential, status: "auth_required" | "ready" | "action_required",
    authorization?: { label?: string; completedAt: Date }) {
    const encrypted = encrypt(row, credential);
    const updated = await db.updateCustomMcpServer(row.id, row.user_id, row.revision, {
      status,
      ...(authorization?.label !== undefined ? { name: authorization.label } : {}),
      ...(authorization ? { discoveredAt: authorization.completedAt } : {}),
      enabled: status === "ready" && Boolean(credential.grant?.scopes.length),
      tools: Object.entries(FIGMA_ACTIONS).map(([name, action]) => ({
        name, description: action.description, inputSchema: z.toJSONSchema(action.schema, { io: "input" }),
        enabled: status === "ready" && (credential.grant?.scopes.includes(action.scope) ?? false),
        approval: action.risk === "read" ? "allow" : "always_ask",
      })),
      pendingExpiresAt: !row.discovered_at && !credential.grant && credential.pending ? new Date(credential.pending.expiresAt) : null,
      expectedEncryptedCredentials: row.encrypted_credentials,
      encryptedCredentials: encrypted,
    });
    if (!updated) throw new FigmaConnectionError("conflict");
    return { ...row, revision: updated.revision, status, encrypted_credentials: encrypted };
  }
  async function persistGrant(row: FigmaRow, credential: Credential) {
    const encrypted = encrypt(row, credential);
    if (!await db.updateCustomMcpCredentialsIfCurrent(row.id, row.user_id, row.revision, row.encrypted_credentials,
      encrypted, "ready")) throw new FigmaConnectionError("conflict");
    return { ...row, encrypted_credentials: encrypted };
  }
  function withoutGrant(credential: Credential): Credential {
    const { providerUserId, pending } = credential;
    return { kind: "figma_rest", providerUserId, pending: pending && pending.expiresAt > now() ? pending : undefined };
  }
  function grantForCall(row: FigmaRow, grant: z.infer<typeof grantSchema>, credential: Credential) {
    return {
      accessToken: grant.accessToken,
      scopes: grant.scopes,
      revision: row.revision,
      async markRejected() {
        try {
          await persist(row, withoutGrant(credential), "action_required");
        } catch (error: unknown) {
          // A refresh, reauthorization, or disconnect may already own the row.
          if (!(error instanceof FigmaConnectionError) || error.code !== "conflict") throw error;
        }
      },
    };
  }
  async function exchange(path: "token" | "refresh", params: Record<string, string>) {
    return providerToken.parse(await requestFigma({
      url: new URL(`${FIGMA_REST_PRESET.url}/oauth/${path}`), method: "POST", fetcher: options.fetcher, maxBytes: 64 * 1024,
      headers: {
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(params).toString(),
    }));
  }
  function grantFromProvider(value: z.infer<typeof providerToken>, previous?: z.infer<typeof grantSchema>) {
    const ceiling = previous?.scopes ?? FIGMA_SCOPES;
    const reported = value.scope?.split(/[\s,]+/) ?? ceiling;
    return grantSchema.parse({
      accessToken: value.access_token,
      refreshToken: value.refresh_token ?? previous?.refreshToken,
      expiresAt: now() + value.expires_in * 1000,
      scopes: ceiling.filter(scope => reported.includes(scope)),
    });
  }
  async function recover(row: FigmaRow, credential: Credential, error: unknown): Promise<never> {
    await persist(row, credential, credential.grant ? "ready" : "action_required")
      .catch((failure: unknown) => console.warn("[figma] connection recovery failed", failure instanceof Error ? failure.name : "unknown"));
    throw error instanceof FigmaConnectionError ? error : new FigmaConnectionError("provider");
  }

  return {
    configured,
    grantedScopes(row: BokioCredentialRow): readonly string[] {
      return configured && row.status === "ready" ? decrypt(row).grant?.scopes ?? [] : [];
    },
    async start(userId: string, label?: string): Promise<string> {
      requireConfigured();
      let row = await db.getCustomMcpPresetForBroker(FIGMA_REST_PRESET.id, userId);
      if (!row) {
        try {
          await db.createCustomMcpServer({ id: randomUUID(), userId, presetId: FIGMA_REST_PRESET.id, name: FIGMA_REST_PRESET.name,
            url: FIGMA_REST_PRESET.url, authMode: "oauth", pendingExpiresAt: new Date(now() + ATTEMPT_TTL_MS) });
        } catch (error: unknown) {
          if (!error || typeof error !== "object" || !("code" in error) || error.code !== "23505") throw error;
        }
        row = await db.getCustomMcpPresetForBroker(FIGMA_REST_PRESET.id, userId);
      }
      if (!row) throw new FigmaConnectionError("unavailable");
      row = await requireRow(userId, row.id);
      const existing = decrypt(row);
      requireReconnectIdentity(row, existing);
      if ((existing.lockedUntil ?? 0) > now()) throw new FigmaConnectionError("conflict");
      const state = credentialCrypto.encryptCustomMcpOAuthState({
        kind: "figma_rest", userId, serverId: row.id, nonce: randomBytes(24).toString("base64url"),
      }, encryptionKey);
      const verifier = randomBytes(32).toString("base64url");
      const pending = { state, verifier, expiresAt: now() + ATTEMPT_TTL_MS, label: labelSchema.optional().parse(label) };
      await persist(row, { kind: "figma_rest", providerUserId: existing.providerUserId, grant: existing.grant, pending },
        existing.grant ? "ready" : "auth_required");
      const url = new URL("https://www.figma.com/oauth");
      url.search = new URLSearchParams({
        client_id: clientId!, redirect_uri: redirect.href, response_type: "code",
        state, scope: FIGMA_SCOPES.join(" "),
        code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
      }).toString();
      return url.href;
    },
    async complete(state: string, code: string): Promise<{ serverId: string }> {
      requireConfigured();
      z.string().min(32).max(512).regex(/^s[0-9]+(?:\.[A-Za-z0-9_-]+){3}$/).parse(state);
      token.parse(code);
      const binding = stateSchema.parse(credentialCrypto.decryptCustomMcpOAuthState(state, encryptionKey));
      const row = await requireRow(binding.userId, binding.serverId);
      const credential = decrypt(row);
      const { pending, providerUserId, grant: previousGrant, lockedUntil } = credential;
      if (!pending || pending.expiresAt <= now() || pending.state.length !== state.length
        || !timingSafeEqual(Buffer.from(pending.state), Buffer.from(state))) throw new FigmaConnectionError("invalid");
      requireReconnectIdentity(row, credential);
      if ((lockedUntil ?? 0) > now()) throw new FigmaConnectionError("conflict");
      const previous = { kind: "figma_rest" as const, providerUserId, grant: previousGrant };
      const claimed = await persist(row, { ...previous, lockedUntil: now() + LOCK_TTL_MS }, previousGrant ? "ready" : "auth_required");
      try {
        const value = await exchange("token", { code, redirect_uri: redirect.href,
          grant_type: "authorization_code", code_verifier: pending.verifier });
        const authorizedUserId = figmaUserId.parse(value.user_id_string);
        if (providerUserId && providerUserId !== authorizedUserId) {
          await persist(claimed, previous, previousGrant ? "ready" : "action_required");
          throw new FigmaConnectionError("account_mismatch");
        }
        // Consent publishes the authorized tool catalog. Token refresh never advances this timestamp.
        const previousAuthorization = new Date(row.discovered_at ?? row.created_at).getTime();
        const completedAt = new Date(Math.max(now(), previousAuthorization + 1));
        await persist(claimed, { kind: "figma_rest", providerUserId: authorizedUserId, grant: grantFromProvider(value) }, "ready", {
          label: pending.label, completedAt,
        });
        return { serverId: row.id };
      } catch (error: unknown) {
        if (error instanceof FigmaConnectionError && error.code === "account_mismatch") throw error;
        return recover(claimed, previous, error);
      }
    },
    async resolveGrant(userId: string, serverId: string, forceRefresh = false, expectedRevision?: number) {
      requireConfigured();
      const row = await requireRow(userId, serverId);
      if (expectedRevision !== undefined && row.revision !== expectedRevision) throw new FigmaConnectionError("conflict");
      const credential = decrypt(row);
      const { grant } = credential;
      if (row.status !== "ready" || !grant) throw new FigmaConnectionError("unavailable");
      if ((credential.lockedUntil ?? 0) > now()) throw new FigmaConnectionError("conflict");
      if (!forceRefresh && grant.expiresAt - now() > LOCK_TTL_MS) return grantForCall(row, grant, credential);
      const identity = withoutGrant(credential);
      const claimed = await persistGrant(row, { ...identity, grant, lockedUntil: now() + LOCK_TTL_MS });
      let refreshed: z.infer<typeof grantSchema>;
      try {
        const value = await exchange("refresh", { refresh_token: grant.refreshToken });
        refreshed = grantFromProvider(value, grant);
      } catch (error: unknown) {
        if (error instanceof FigmaConnectionError && (error.code === "rejected" || error.code === "expired")) {
          return recover(claimed, identity, error);
        }
        // Figma refresh tokens can be reused after a transient failure.
        await persistGrant(claimed, { ...identity, grant });
        throw new FigmaConnectionError("provider");
      }
      const next = { ...identity, grant: refreshed };
      const updated = refreshed.scopes.length === grant.scopes.length
        ? await persistGrant(claimed, next)
        : await persist(claimed, next, "ready");
      return grantForCall(updated, refreshed, next);
    },
    async rename(userId: string, serverId: string, label: string): Promise<void> {
      const row = await requireRow(userId, serverId);
      if ((decrypt(row).lockedUntil ?? 0) > now()) throw new FigmaConnectionError("conflict");
      if (!await db.updateCustomMcpServer(row.id, userId, row.revision, {
        name: labelSchema.parse(label), expectedEncryptedCredentials: row.encrypted_credentials,
      })) {
        throw new FigmaConnectionError("conflict");
      }
    },
    async disconnect(userId: string, row: BokioCredentialRow): Promise<void> {
      // Figma REST does not expose a token revocation endpoint. Delete the
      // encrypted grant and pending state under the same revision fence.
      const current = await requireRow(userId, row.id);
      if (!await db.deleteCustomMcpServerIfRevision?.(current.id, userId, current.revision)) {
        throw new FigmaConnectionError("conflict");
      }
    },
  };
}

export type FigmaOAuthManager = ReturnType<typeof createFigmaOAuthManager>;
