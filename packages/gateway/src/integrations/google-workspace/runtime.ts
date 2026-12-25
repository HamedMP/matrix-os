import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { nativeMobileTargetPolicy, type NativeMobileTarget } from "@matrix-os/contracts";
import { z } from "zod/v4";
import type { ConnectedServicesTable } from "../../platform-db.js";
import { timingSafeStringEquals } from "../../security/timing-safe.js";
import { decryptCustomMcpCredential, encryptCustomMcpCredential } from "../custom-mcp/crypto.js";
import { GOOGLE_WORKSPACE_AUTHORIZE, GoogleWorkspaceOAuthError, WorkspaceCredentialsSchema, type GoogleWorkspaceOAuth } from "./oauth.js";
import type { GoogleWorkspaceStore } from "./store.js";
import { GOOGLE_WORKSPACE_SERVICES, googleWorkspaceAccountId, isGoogleWorkspaceService,
  type GoogleWorkspaceAction, type GoogleWorkspaceActionInput, type GoogleWorkspaceService } from "./types.js";

export const WorkspaceState = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const label = z.string().trim().min(1).max(100);
const statePayload = z.strictObject({ service: z.enum(GOOGLE_WORKSPACE_SERVICES), verifier: WorkspaceState,
  label: label.optional(), redirectUri: z.string().max(512).optional() });
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const binding = (owner: string, key: string) => ({ userId: `google-workspace:${owner}`, serverId: key });

export interface GoogleWorkspaceProvider {
  oauth: GoogleWorkspaceOAuth;
  action: GoogleWorkspaceAction;
}

export function createGoogleWorkspaceRuntime(options: {
  store: GoogleWorkspaceStore; encryptionKey: Buffer; browserOrigin: string;
  providers: Partial<Record<GoogleWorkspaceService, GoogleWorkspaceProvider>>;
  isEnabled(owner: string, service: GoogleWorkspaceService): Promise<boolean>;
  isLegacyRetired?(owner: string, service: GoogleWorkspaceService): Promise<boolean>;
  nativeMobileTarget?: NativeMobileTarget; now?: () => number;
  admit?<T>(owner: string, work: () => Promise<T>): Promise<T>;
}) {
  const { store, providers, encryptionKey, isEnabled, admit, now = Date.now } = options;
  const origin = new URL(options.browserOrigin);
  if (encryptionKey.length !== 32 || origin.origin !== options.browserOrigin || origin.protocol !== "https:") {
    throw new GoogleWorkspaceOAuthError();
  }
  const nativeReturn = nativeMobileTargetPolicy(options.nativeMobileTarget).integrationRedirectUri;
  const proofFor = (state: string) => createHmac("sha256", encryptionKey).update(`matrix-google-workspace:v1:${state}`).digest("hex");
  const encrypt = (payload: unknown, owner: string, key: string) => encryptCustomMcpCredential(payload, encryptionKey, binding(owner, key));
  const decrypt = (encrypted: string, owner: string, key: string) => decryptCustomMcpCredential(encrypted, encryptionKey, binding(owner, key));
  function verifyProof(state: string, proof: string) {
    WorkspaceState.parse(state);
    if (!/^[0-9a-f]{64}$/.test(proof) || !timingSafeEqual(Buffer.from(proof, "hex"), Buffer.from(proofFor(state), "hex"))) {
      throw new GoogleWorkspaceOAuthError("consent_required");
    }
  }
  async function requireEnabled(owner: string, service: GoogleWorkspaceService) {
    const provider = providers[service];
    if (!provider || !await isEnabled(owner, service)) throw new GoogleWorkspaceOAuthError("unavailable");
    return provider;
  }
  async function activeGrant(owner: string, service: GoogleWorkspaceService, id: string) {
    const row = await store.getGrant(owner, service, id);
    if (!row || row.status !== "active" || row.revoking) throw new GoogleWorkspaceOAuthError("consent_required");
    return row;
  }
  async function readGrant(owner: string, service: GoogleWorkspaceService, id: string, refresh = false, signal?: AbortSignal) {
    const provider = await requireEnabled(owner, service);
    const row = await activeGrant(owner, service, id);
    const key = `grant:${id}`;
    const credential = WorkspaceCredentialsSchema.parse(decrypt(row.encrypted, owner, key));
    if (!refresh && credential.expiresAt > now() + 30_000) return { credential, revision: row.revision, subject: row.subject, provider };
    const updated = await provider.oauth.refresh(credential, signal).catch(async (error: unknown) => {
      if (error instanceof GoogleWorkspaceOAuthError && error.code === "invalid_grant") {
        await store.markExpired(owner, id, row.revision);
        throw new GoogleWorkspaceOAuthError("consent_required");
      }
      throw error;
    });
    const saved = await store.refresh(owner, id, row.revision, encrypt(updated, owner, key));
    const current = await activeGrant(owner, service, id);
    const currentCredential = WorkspaceCredentialsSchema.parse(decrypt(current.encrypted, owner, key));
    // A competing refresh can advance the revision of the same provider grant.
    if (!saved && (current.revision === row.revision || current.subject !== row.subject
      || currentCredential.clientId !== credential.clientId || !timingSafeStringEquals(currentCredential.refreshToken, credential.refreshToken)
      || currentCredential.expiresAt <= now())) {
      throw new GoogleWorkspaceOAuthError("unavailable");
    }
    return { credential: currentCredential, revision: current.revision, subject: current.subject, provider };
  }

  async function claimContactCreate(subject: string, signal?: AbortSignal) {
    // Only retry admission, never the People API write. All runtimes share the verified Google subject.
    const key = hash(subject);
    const deadline = performance.now() + 12_000;
    for (let wait = 50; performance.now() < deadline; wait = Math.min(wait * 2, 500)) {
      signal?.throwIfAborted();
      const release = await store.tryClaimContactCreate(key);
      if (release) return { release, deadline };
      await delay(wait, undefined, { signal });
    }
    throw new GoogleWorkspaceOAuthError("unavailable");
  }

  return {
    supports: (service: string): service is GoogleWorkspaceService => isGoogleWorkspaceService(service) && !!providers[service],
    eligible: async (owner: string, service: string) => isGoogleWorkspaceService(service) && !!providers[service] && await isEnabled(owner, service),
    async legacyRetired(owner: string, service: string) {
      return isGoogleWorkspaceService(service) && !!providers[service]
        && !!options.isLegacyRetired && await options.isLegacyRetired(owner, service) && await isEnabled(owner, service);
    },
    async start(owner: string, service: GoogleWorkspaceService, accountLabel?: string, redirectUri?: string) {
      await requireEnabled(owner, service);
      if (redirectUri !== undefined && redirectUri !== nativeReturn) throw new GoogleWorkspaceOAuthError("consent_required");
      const state = randomBytes(32).toString("base64url");
      const stateHash = hash(state);
      const verifier = randomBytes(32).toString("base64url");
      const timestamp = now();
      const payload = statePayload.parse({ service, verifier, label: accountLabel, redirectUri });
      await store.saveConsent({ owner, hash: stateHash, encrypted: encrypt(payload, owner, `state:${stateHash}`),
        now: new Date(timestamp), expiresAt: new Date(timestamp + 600_000) });
      const url = new URL(GOOGLE_WORKSPACE_AUTHORIZE, origin);
      url.searchParams.set("state", state);
      return url.href;
    },
    async authorize(owner: string, state: string) {
      const stateHash = hash(WorkspaceState.parse(state));
      const row = await store.inspectConsent(stateHash, owner, new Date(now()));
      if (!row || row.owner !== owner) throw new GoogleWorkspaceOAuthError("consent_required");
      const attempt = statePayload.parse(decrypt(row.encrypted, row.owner, `state:${stateHash}`));
      const provider = await requireEnabled(owner, attempt.service);
      return { url: provider.oauth.authorize(state, attempt.verifier), proof: proofFor(state) };
    },
    async complete(state: string, proof: string, code?: string, signal?: AbortSignal) {
      verifyProof(state, proof);
      const stateHash = hash(state);
      const row = await store.consumeConsent(stateHash, new Date(now()));
      if (!row || !code) return null;
      const attempt = statePayload.parse(decrypt(row.encrypted, row.owner, `state:${stateHash}`));
      if (attempt.redirectUri !== undefined && attempt.redirectUri !== nativeReturn) throw new GoogleWorkspaceOAuthError("consent_required");
      const provider = await requireEnabled(row.owner, attempt.service);
      const result = await provider.oauth.exchange(code, attempt.verifier, signal);
      const persist = async () => {
        await requireEnabled(row.owner, attempt.service);
        return store.connect({ owner: row.owner, service: attempt.service, subject: result.subject, email: result.email,
          label: attempt.label, scopes: result.credentials.scopes,
          encrypt: id => encrypt(result.credentials, row.owner, `grant:${id}`) });
      };
      const connection = admit ? await admit(row.owner, persist) : await persist();
      return { connection, redirectUri: attempt.redirectUri };
    },
    async execute(owner: string, connection: Pick<ConnectedServicesTable, "id" | "user_id" | "service" | "pipedream_account_id">,
      input: GoogleWorkspaceActionInput) {
      if (owner !== connection.user_id || !isGoogleWorkspaceService(connection.service)
        || connection.pipedream_account_id !== googleWorkspaceAccountId(connection.id)) throw new GoogleWorkspaceOAuthError("consent_required");
      const service = connection.service;
      const current = await readGrant(owner, service, connection.id, false, input.signal);
      const claim = service === "google_contacts" && input.actionId === "create_contact"
        ? await claimContactCreate(current.subject, input.signal) : undefined;
      try {
        // A slow DB response can outlive the lease. Reserve the full provider deadline before dispatch.
        if (claim && performance.now() >= claim.deadline) throw new GoogleWorkspaceOAuthError("unavailable");
        return await current.provider.action(current.credential, { ...input, beforeSend: async () => {
          await input.beforeSend?.();
          await requireEnabled(owner, service);
          if ((await activeGrant(owner, service, connection.id)).revision !== current.revision) throw new GoogleWorkspaceOAuthError("consent_required");
        } });
      } finally {
        // A failed release must not turn a successful create into an ambiguous result. The lease will expire.
        await claim?.release().catch((error: unknown) => {
          console.warn("[google-workspace] Contact lease cleanup failed", error instanceof Error ? error.name : "UnknownError");
        });
      }
    },
    async refresh(owner: string, service: GoogleWorkspaceService, id: string, signal?: AbortSignal) {
      await readGrant(owner, service, id, true, signal);
    },
    async revoke(owner: string, service: GoogleWorkspaceService, id: string) {
      const signal = AbortSignal.timeout(10_000);
      const provider = providers[service];
      const row = await store.getGrant(owner, service, id);
      if (!provider || !row) return false;
      const revision = await store.beginRevoke(owner, id, row.revision);
      if (!revision) return false;
      await provider.oauth.revoke(WorkspaceCredentialsSchema.parse(decrypt(row.encrypted, owner, `grant:${id}`)), signal);
      return store.remove(owner, id, revision);
    },
  };
}

export type GoogleWorkspaceRuntime = ReturnType<typeof createGoogleWorkspaceRuntime>;
