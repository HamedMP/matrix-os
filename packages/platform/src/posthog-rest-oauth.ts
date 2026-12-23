import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod/v4";
import { allowsPostHogRestScope, POSTHOG_REST_ACTIONS, POSTHOG_REST_PRESETS, POSTHOG_REST_REGION, POSTHOG_REST_SCOPES,
  postHogRestRegionForPreset, type PostHogRestRegion } from "@matrix-os/contracts/posthog-rest-integration";
import type { BokioCredentialCrypto } from "./bokio-oauth.js";
import type { FigmaCredentialStore } from "./figma-oauth.js";
import { PostHogRestError, postHogUuid, requestPostHogRest } from "./posthog-rest.js";

const token = z.string().min(1).max(8192).regex(/^[^\s\x00-\x1f\x7f]+$/);
const label = z.string().trim().min(1).max(100);
const scope = z.array(z.enum(POSTHOG_REST_SCOPES)).max(POSTHOG_REST_SCOPES.length);
const projectList = z.array(z.number().int().positive()).max(5000);
const organizationList = z.array(postHogUuid).max(1000);
const grantSchema = z.strictObject({ accessToken: token, refreshToken: token, expiresAt: z.number().int(), scopes: scope,
  projects: projectList, organizations: organizationList });
const tokenReply = z.object({ access_token: token, refresh_token: token.optional(), token_type: z.string().regex(/^bearer$/i),
  expires_in: z.number().int().min(1).max(604_800), scope: z.string().max(4096), scoped_teams: projectList,
  scoped_organizations: organizationList, posthog_region: POSTHOG_REST_REGION });
const identityReply = z.object({ sub: postHogUuid });
const stateSchema = z.strictObject({ kind: z.literal("posthog_rest"), userId: z.uuid(), serverId: z.uuid(), region: POSTHOG_REST_REGION, nonce: token });
const credentialSchema = z.strictObject({ clientId: token, subject: token.max(128).optional(), grant: grantSchema.optional(),
  pending: z.strictObject({ state: token, verifier: token, expiresAt: z.number().int(), label: label.optional() }).optional(),
  lock: z.number().int().optional(), removing: z.literal(true).optional() });
type Credential = z.infer<typeof credentialSchema>;
type Grant = z.infer<typeof grantSchema>;
export type PostHogRestRow = NonNullable<Awaited<ReturnType<FigmaCredentialStore["getCustomMcpServerForBroker"]>>>;
export type PostHogRestStore = FigmaCredentialStore;
type Client = { clientId: string; clientSecret: string };
const ATTEMPT_MS = 10 * 60_000;
const CLAIM_MS = 45_000;

function keepsOrNarrows<T>(previous: T[], next: T[]) {
  return !previous.length || (next.length > 0 && next.every(item => previous.includes(item)));
}

const tools = Object.entries(POSTHOG_REST_ACTIONS).map(([name, action]) => ({ name, action, inputSchema: z.toJSONSchema(action.schema) }));

export function createPostHogRestOAuth(options: {
  db: PostHogRestStore; encryptionKey: Buffer; credentialCrypto: BokioCredentialCrypto;
  clients: Partial<Record<PostHogRestRegion, Client>>; redirectUri: string; fetcher?: typeof fetch; now?: () => number;
}) {
  const { db, encryptionKey, credentialCrypto, clients } = options;
  const now = options.now ?? Date.now;
  const redirect = new URL(options.redirectUri);
  for (const client of Object.values(clients)) {
    if (!token.max(512).safeParse(client.clientId).success || !token.safeParse(client.clientSecret).success
      || encryptionKey.length !== 32 || redirect.protocol !== "https:" || redirect.username || redirect.password || redirect.search || redirect.hash) {
      throw new PostHogRestError("invalid");
    }
  }
  function clientFor(region: PostHogRestRegion): Client {
    const client = clients[region];
    if (!client) throw new PostHogRestError("unavailable");
    return client;
  }
  function checkedRow(row: PostHogRestRow | null, userId: string, serverId: string, region: PostHogRestRegion) {
    const { id, origin } = POSTHOG_REST_PRESETS[region];
    if (!row || row.id !== serverId || row.user_id !== userId || row.preset_id !== id || row.url !== origin || row.auth_mode !== "oauth") {
      throw new PostHogRestError("forbidden");
    }
    return row;
  }
  async function rowFor(userId: string, serverId: string, region: PostHogRestRegion) {
    return checkedRow(await db.getCustomMcpServerForBroker(serverId, userId), userId, serverId, region);
  }
  function credentials(row: PostHogRestRow, client: Client): Credential {
    const value = row.encrypted_credentials
      ? credentialSchema.parse(credentialCrypto.decryptCustomMcpCredential(row.encrypted_credentials, encryptionKey,
        { userId: row.user_id, serverId: row.id }))
      : { clientId: client.clientId };
    if (value.clientId !== client.clientId) throw new PostHogRestError("unavailable");
    return value;
  }
  async function save(row: PostHogRestRow, credential: Credential, status: "ready" | "auth_required" | "action_required",
    consent?: { label?: string; at: Date }) {
    const encryptedCredentials = credentialCrypto.encryptCustomMcpCredential(credential, encryptionKey, { userId: row.user_id, serverId: row.id });
    const updated = await db.updateCustomMcpServer(row.id, row.user_id, row.revision, { status,
      enabled: status === "ready" && Boolean(credential.grant?.scopes.length), encryptedCredentials,
      expectedEncryptedCredentials: row.encrypted_credentials,
      ...(consent ? { discoveredAt: consent.at, ...(consent.label ? { name: consent.label } : {}) } : {}),
      pendingExpiresAt: !row.discovered_at && status === "auth_required"
        ? new Date(credential.pending?.expiresAt ?? now() + ATTEMPT_MS) : null,
      tools: tools.map(({ name, action, inputSchema }) => ({ name, description: action.description, inputSchema,
        enabled: status === "ready" && allowsPostHogRestScope(credential.grant?.scopes ?? [], action.scope),
        approval: action.risk === "read" ? "allow" : "always_ask" })),
    });
    if (!updated) throw new PostHogRestError("conflict");
    return { ...row, revision: updated.revision, status, encrypted_credentials: encryptedCredentials };
  }
  async function saveGrant(row: PostHogRestRow, credential: Credential) {
    const encrypted = credentialCrypto.encryptCustomMcpCredential(credential, encryptionKey, { userId: row.user_id, serverId: row.id });
    if (!await db.updateCustomMcpCredentialsIfCurrent(row.id, row.user_id, row.revision, row.encrypted_credentials, encrypted, "ready")) {
      throw new PostHogRestError("conflict");
    }
    return { ...row, encrypted_credentials: encrypted };
  }
  function assertUnlocked(value: Credential) {
    if ((value.lock ?? 0) > now()) throw new PostHogRestError("conflict");
  }
  async function restore(row: PostHogRestRow, value: Credential, status?: "action_required") {
    await save(row, value, status ?? (value.grant ? "ready" : "action_required"))
      .catch(error => console.warn("[posthog] credential recovery failed", error instanceof Error ? error.name : "unknown"));
  }
  function providerForm(region: PostHogRestRegion, path: "/oauth/token/" | "/oauth/revoke/", params: Record<string, string>) {
    const client = clientFor(region);
    return requestPostHogRest({ region, url: new URL(path, POSTHOG_REST_PRESETS[region].origin), method: "POST",
      form: new URLSearchParams({ ...params, client_id: client.clientId, client_secret: client.clientSecret }),
      fetcher: options.fetcher, maxBytes: 64 * 1024, ...(path === "/oauth/revoke/" ? { revoke: true as const } : {}) });
  }
  async function exchange(region: PostHogRestRegion, fields: Record<string, string>, previous?: Grant): Promise<Grant> {
    const parsed = tokenReply.safeParse(await providerForm(region, "/oauth/token/", fields));
    if (!parsed.success) throw new PostHogRestError("provider");
    const value = parsed.data;
    if (value.posthog_region !== region) throw new PostHogRestError("rejected");
    const projects = [...new Set(value.scoped_teams)];
    const organizations = [...new Set(value.scoped_organizations)];
    const granted = value.scope.split(/\s+/);
    const ceiling = previous?.scopes ?? POSTHOG_REST_SCOPES;
    if (previous && (!keepsOrNarrows(previous.projects, projects)
      || !keepsOrNarrows(previous.organizations, organizations))) throw new PostHogRestError("rejected");
    const result = grantSchema.parse({ accessToken: value.access_token, refreshToken: value.refresh_token ?? previous?.refreshToken,
      expiresAt: now() + value.expires_in * 1000, projects, organizations,
      scopes: ceiling.filter(item => allowsPostHogRestScope(granted, item)) });
    if (!result.scopes.length) throw new PostHogRestError("rejected");
    return result;
  }
  function revoke(region: PostHogRestRegion, token: string, tokenType: "access_token" | "refresh_token") {
    return providerForm(region, "/oauth/revoke/", { token, token_type_hint: tokenType });
  }
  return {
    configured: (region: PostHogRestRegion) => Boolean(clients[region]),
    grantedScopes(row: PostHogRestRow, region: PostHogRestRegion) {
      const client = clients[region];
      if (!client || row.status !== "ready") return [];
      try {
        return credentials(checkedRow(row, row.user_id, row.id, region), client).grant?.scopes ?? [];
      } catch (error: unknown) {
        console.warn("[posthog] credential inventory unavailable", error instanceof Error ? error.name : "unknown");
        return [];
      }
    },
    async start(userId: string, region: PostHogRestRegion, requestedLabel?: string): Promise<string> {
      const client = clientFor(region);
      const preset = POSTHOG_REST_PRESETS[region];
      const accountLabel = label.optional().parse(requestedLabel);
      let row = await db.getCustomMcpPresetForBroker(preset.id, userId);
      if (!row) {
        try {
          await db.createCustomMcpServer({ id: randomUUID(), userId, presetId: preset.id, name: preset.label,
            url: preset.origin, authMode: "oauth", pendingExpiresAt: new Date(now() + ATTEMPT_MS) });
        } catch (error: unknown) {
          if (!error || typeof error !== "object" || !("code" in error) || error.code !== "23505") throw error;
        }
        row = await db.getCustomMcpPresetForBroker(preset.id, userId);
      }
      if (!row) throw new PostHogRestError("unavailable");
      const current = checkedRow(row, userId, row.id, region);
      const old = credentials(current, client);
      assertUnlocked(old);
      if (old.removing) throw new PostHogRestError("conflict");
      const state = credentialCrypto.encryptCustomMcpOAuthState({ kind: "posthog_rest", userId, serverId: row.id,
        region, nonce: randomBytes(24).toString("base64url") }, encryptionKey);
      const verifier = randomBytes(32).toString("base64url");
      await save(current, { ...old, lock: undefined, pending: { state, verifier, expiresAt: now() + ATTEMPT_MS, label: accountLabel } },
        old.grant && current.status === "ready" ? "ready" : "auth_required");
      const url = new URL("/oauth/authorize/", preset.origin);
      // insight:write includes insight:read. openid supplies a stable regional account subject.
      url.search = new URLSearchParams({ client_id: client.clientId, redirect_uri: redirect.href, response_type: "code", state,
        scope: "openid project:read query:read insight:write", code_challenge_method: "S256",
        code_challenge: createHash("sha256").update(verifier).digest("base64url") }).toString();
      return url.href;
    },
    async complete(state: string, code: string): Promise<{ serverId: string }> {
      token.max(512).parse(state);
      token.parse(code);
      const binding = stateSchema.parse(credentialCrypto.decryptCustomMcpOAuthState(state, encryptionKey));
      const { userId, serverId, region } = binding;
      const row = await rowFor(userId, serverId, region);
      const old = credentials(row, clientFor(region));
      const { pending, ...prior } = old;
      assertUnlocked(old);
      if (old.removing || !pending || pending.expiresAt <= now() || pending.state.length !== state.length
        || !timingSafeEqual(Buffer.from(pending.state), Buffer.from(state))) throw new PostHogRestError("invalid");
      const restorable = { ...prior, lock: undefined };
      const claimed = await save(row, { ...restorable, lock: now() + CLAIM_MS }, old.grant && row.status === "ready" ? "ready" : "auth_required");
      let accepted: Grant | undefined;
      try {
        accepted = await exchange(region, { grant_type: "authorization_code", code, code_verifier: pending.verifier, redirect_uri: redirect.href });
        const { sub } = identityReply.parse(await requestPostHogRest({ region, method: "GET", authorization: `Bearer ${accepted.accessToken}`,
          fetcher: options.fetcher, url: new URL("/oauth/userinfo/", POSTHOG_REST_PRESETS[region].origin), maxBytes: 64 * 1024 }));
        if (old.subject && old.subject !== sub) throw new PostHogRestError("account_mismatch");
        const at = new Date(Math.max(now(), new Date(row.discovered_at ?? row.created_at).getTime() + 1));
        await save(claimed, { ...restorable, subject: sub, grant: accepted }, "ready", { label: pending.label, at });
        return { serverId };
      } catch (error: unknown) {
        if (accepted && accepted.accessToken !== old.grant?.accessToken) {
          const revocations = [revoke(region, accepted.accessToken, "access_token")];
          if (accepted.refreshToken !== old.grant?.refreshToken) revocations.push(revoke(region, accepted.refreshToken, "refresh_token"));
          for (const result of await Promise.allSettled(revocations)) {
            if (result.status === "rejected") console.warn("[posthog] rejected grant revocation failed", result.reason instanceof Error ? result.reason.name : "unknown");
          }
        }
        await restore(claimed, restorable, row.status === "ready" ? undefined : "action_required");
        throw error;
      }
    },
    async resolveGrant(userId: string, serverId: string, region: PostHogRestRegion, expectedRevision: number, force = false) {
      let row = await rowFor(userId, serverId, region);
      if (row.revision !== expectedRevision || row.status !== "ready") throw new PostHogRestError("conflict");
      let value = credentials(row, clientFor(region));
      let grant = value.grant;
      assertUnlocked(value);
      if (value.removing || !grant) throw new PostHogRestError("forbidden");
      if (force || grant.expiresAt - now() <= CLAIM_MS) {
        const claimed = await saveGrant(row, { ...value, lock: now() + CLAIM_MS });
        const previous = grant;
        try {
          grant = await exchange(region, { grant_type: "refresh_token", refresh_token: grant.refreshToken }, grant);
        } catch (error: unknown) {
          // A lost response can conceal a successful rotation. Keep the prior grant for revocation without retrying its refresh token.
          await restore(claimed, { ...value, lock: undefined }, "action_required");
          throw error;
        }
        value = { ...value, grant, lock: undefined };
        const scopeChanged = grant.scopes.length !== previous.scopes.length || grant.projects.length !== previous.projects.length
          || grant.organizations.length !== previous.organizations.length;
        row = scopeChanged ? await save(claimed, value, "ready") : await saveGrant(claimed, value);
      }
      return { ...grant, revision: row.revision, markRejected: () => restore(row, value, "action_required") };
    },
    async rename(userId: string, row: PostHogRestRow, nextLabel: string) {
      const region = postHogRestRegionForPreset(row.preset_id);
      if (!region) return false;
      const current = checkedRow(row, userId, row.id, region);
      const value = credentials(current, clientFor(region));
      assertUnlocked(value);
      if (value.removing || !await db.updateCustomMcpServer(row.id, userId, row.revision, {
        name: label.parse(nextLabel), expectedEncryptedCredentials: row.encrypted_credentials,
      })) throw new PostHogRestError("conflict");
      return true;
    },
    async disconnect(userId: string, serverId: string) {
      const found = await db.getCustomMcpServerForBroker(serverId, userId);
      const region = found && postHogRestRegionForPreset(found.preset_id);
      if (!region) return false;
      const row = checkedRow(found, userId, serverId, region);
      const old = credentials(row, clientFor(region));
      assertUnlocked(old);
      const claimed = await save(row, { ...old, pending: undefined, removing: true, lock: now() + CLAIM_MS }, "action_required");
      try {
        if (old.grant) {
          await revoke(region, old.grant.refreshToken, "refresh_token");
          await revoke(region, old.grant.accessToken, "access_token");
        }
        if (!await db.deleteCustomMcpServerIfRevision?.(serverId, userId, claimed.revision)) throw new PostHogRestError("conflict");
      } catch (error: unknown) {
        await restore(claimed, { ...old, pending: undefined, removing: true, lock: undefined }, "action_required");
        throw error;
      }
      return true;
    },
  };
}

export type PostHogRestOAuth = ReturnType<typeof createPostHogRestOAuth>;
