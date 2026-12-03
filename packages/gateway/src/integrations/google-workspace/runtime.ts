import type { Hono } from "hono";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { matrixOAuthAuthorizePath, nativeMobileTargetPolicy, type NativeMobileTarget } from "@matrix-os/contracts";
import { z } from "zod/v4";
import type { ConnectedServicesTable } from "../../platform-db.js";
import { timingSafeStringEquals } from "../../security/timing-safe.js";
import type { createLinearOAuth } from "../linear/oauth.js";
import { decryptCustomMcpCredential, encryptCustomMcpCredential } from "../custom-mcp/crypto.js";
import { GoogleWorkspaceOAuthError, WorkspaceCredentialsSchema, type WorkspaceCredentials } from "./oauth.js";
import type { GoogleWorkspaceStore } from "./store.js";
import type { RevocationRotationCheckpoint } from "./revocation-rotation.js";
import { IntercomRegionSchema } from "../intercom-connect-apps/regions.js";
import { isZendeskReadAction } from "../zendesk-connect-apps/transport.js";
import { ZendeskTenant } from "../zendesk-connect-apps/tenant.js";
import { WORKSPACE_OAUTH_SERVICES, workspaceAccountId, isWorkspaceOAuthService, workspaceOAuthFamily,
  type GoogleWorkspaceAction, type GoogleWorkspaceActionInput, type WorkspaceOAuthFamily, type WorkspaceOAuthService } from "./types.js";

export const WorkspaceState = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const label = z.string().trim().min(1).max(100);
const statePayload = z.strictObject({ service: z.enum(WORKSPACE_OAUTH_SERVICES), verifier: WorkspaceState,
  label: label.optional(), redirectUri: z.string().max(512).optional(), zendeskTenant: ZendeskTenant.optional(), intercomRegion: IntercomRegionSchema.optional() });
type ConsentSelectionProvider = "zendesk" | "intercom";
const consentProof = z.string().regex(/^[0-9a-f]{64}$/);
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const binding = (family: WorkspaceOAuthFamily, owner: string, key: string) => ({ userId: `${family}:${owner}`, serverId: key });

export interface GoogleWorkspaceProvider {
  oauth: {
    readonly clientId?: string;
    exchangeLinear?: ReturnType<typeof createLinearOAuth>["exchangeLinear"];
    refreshLinear?: ReturnType<typeof createLinearOAuth>["refreshLinear"];
    authorize(state: string, verifier: string, selection?: string): string;
    exchange(code: string, verifier: string, signal?: AbortSignal, selection?: string): Promise<{
      subject: string; email: string | null; displayName?: string; credentials: WorkspaceCredentials;
    }>;
    refresh(credential: WorkspaceCredentials, signal?: AbortSignal): Promise<WorkspaceCredentials>;
    validateRefreshed?(credential: WorkspaceCredentials, signal?: AbortSignal): Promise<void>;
    revoke?(credential: WorkspaceCredentials, signal?: AbortSignal,
      rotation?: RevocationRotationCheckpoint): Promise<void>;
    prepareRevocation?(credential: WorkspaceCredentials, signal?: AbortSignal): Promise<WorkspaceCredentials | null>;
    discardRotated?(credential: WorkspaceCredentials): Promise<void>;
  };
  action: GoogleWorkspaceAction;
  checkAction?(credential: WorkspaceCredentials, input: GoogleWorkspaceActionInput): void;
}

export function createGoogleWorkspaceRuntime(options: {
  store: GoogleWorkspaceStore; encryptionKey?: Buffer; linearEncryptionKey?: Buffer; slackEncryptionKey?: Buffer;
  discordEncryptionKey?: Buffer; githubEncryptionKey?: Buffer; notionEncryptionKey?: Buffer; jiraEncryptionKey?: Buffer; dropboxEncryptionKey?: Buffer; boxEncryptionKey?: Buffer; zendeskEncryptionKey?: Buffer; asanaEncryptionKey?: Buffer; intercomEncryptionKey?: Buffer; airtableEncryptionKey?: Buffer; clickupEncryptionKey?: Buffer; todoistEncryptionKey?: Buffer; hubspotEncryptionKey?: Buffer; stripeEncryptionKey?: Buffer; xeroEncryptionKey?: Buffer; quickbooksEncryptionKey?: Buffer; zoomEncryptionKey?: Buffer; xEncryptionKey?: Buffer; browserOrigin: string;
  providers: Partial<Record<WorkspaceOAuthService, GoogleWorkspaceProvider>>;
  zoomDeauthorizationRoutes?: Hono;
  isEnabled(owner: string, service: WorkspaceOAuthService): Promise<boolean>;
  isLegacyRetired?(owner: string, service: WorkspaceOAuthService): Promise<boolean>;
  nativeMobileTarget?: NativeMobileTarget; now?: () => number;
  admit?<T>(owner: string, work: () => Promise<T>): Promise<T>;
}) {
  const { store, providers, encryptionKey, isEnabled, admit, now = Date.now } = options;
  const origin = new URL(options.browserOrigin);
  const keys = { "google-workspace": encryptionKey, linear: options.linearEncryptionKey, slack: options.slackEncryptionKey,
    discord: options.discordEncryptionKey, github: options.githubEncryptionKey, notion: options.notionEncryptionKey, jira: options.jiraEncryptionKey, dropbox: options.dropboxEncryptionKey, box: options.boxEncryptionKey, zendesk: options.zendeskEncryptionKey, asana: options.asanaEncryptionKey, intercom: options.intercomEncryptionKey, airtable: options.airtableEncryptionKey, clickup: options.clickupEncryptionKey, todoist: options.todoistEncryptionKey, hubspot: options.hubspotEncryptionKey, stripe: options.stripeEncryptionKey, xero: options.xeroEncryptionKey, quickbooks: options.quickbooksEncryptionKey, zoom: options.zoomEncryptionKey, twitter: options.xEncryptionKey };
  const configuredKeys = Object.values(keys).filter((key): key is Buffer => !!key);
  if (configuredKeys.some((key, index) => key.length !== 32 || configuredKeys.slice(0, index).some(other => timingSafeEqual(key, other)))
    || WORKSPACE_OAUTH_SERVICES.some(service => providers[service] && !keys[workspaceOAuthFamily(service)])
    || origin.origin !== options.browserOrigin || origin.protocol !== "https:") {
    throw new GoogleWorkspaceOAuthError();
  }
  const nativeReturn = nativeMobileTargetPolicy(options.nativeMobileTarget).integrationRedirectUri;
  function credentialKey(family: WorkspaceOAuthFamily) {
    const key = keys[family];
    if (!key) throw new GoogleWorkspaceOAuthError("unavailable");
    return key;
  }
  const proofFor = (family: WorkspaceOAuthFamily, state: string) =>
    createHmac("sha256", credentialKey(family)).update(`matrix-${family}:v1:${state}`).digest("hex");
  const encrypt = (family: WorkspaceOAuthFamily, payload: unknown, owner: string, key: string) =>
    encryptCustomMcpCredential(payload, credentialKey(family), binding(family, owner, key));
  const decrypt = (family: WorkspaceOAuthFamily, encrypted: string, owner: string, key: string) =>
    decryptCustomMcpCredential(encrypted, credentialKey(family), binding(family, owner, key));
  const selectionProofFor = (family: ConsentSelectionProvider, state: string) =>
    createHmac("sha256", credentialKey(family)).update(`matrix-${family}-tenant-form:v1:${state}`).digest("hex");
  function verifyProof(proof: string, expected: string) {
    if (!consentProof.safeParse(proof).success || !timingSafeEqual(Buffer.from(proof, "hex"), Buffer.from(expected, "hex"))) {
      throw new GoogleWorkspaceOAuthError("consent_required");
    }
  }
  const linearGrant = (owner: string, id: string, encrypted: string) =>
    WorkspaceCredentialsSchema.parse(decrypt("linear", encrypted, owner, `grant:${id}`));
  function linearRefs(value: unknown) {
    const grant = WorkspaceCredentialsSchema.parse(value);
    if (!("refreshToken" in grant)) throw new GoogleWorkspaceOAuthError();
    const ref = (kind: string, token: string) => createHmac("sha256", credentialKey("linear"))
      .update("matrix-linear/grant-ref/v1/" + kind + "/").update(token).digest("hex");
    return [ref("access", grant.accessToken), ref("refresh", grant.refreshToken)] as const;
  }
  async function recoverIssue(owner: string, provider: GoogleWorkspaceProvider,
    failed?: { revision: string; issued: string }, disconnectId?: string) {
    const deadline = AbortSignal.timeout(10_000);
    const read = (cipher: string) => {
      const grant = WorkspaceCredentialsSchema.parse(decrypt("linear", cipher, owner, "uncommitted"));
      if (!("refreshToken" in grant) || grant.clientId !== provider.oauth.clientId) throw new GoogleWorkspaceOAuthError();
      return grant;
    };
    await store.recoverLinearIssue(owner, failed, (cipher, id, active) => {
      const pending = read(cipher);
      const existing = linearGrant(owner, id, active);
      if (!("refreshToken" in existing) || existing.clientId !== pending.clientId) throw new GoogleWorkspaceOAuthError();
      if (timingSafeStringEquals(pending.refreshToken, existing.refreshToken)) return "same";
      if (timingSafeStringEquals(pending.accessToken, existing.accessToken)) return { defer: encrypt("linear", pending, owner, `grant:${id}`) };
      return "distinct";
    }, async cipher => {
      deadline.throwIfAborted();
      if (!provider.oauth.revoke) throw new GoogleWorkspaceOAuthError();
      await provider.oauth.revoke(read(cipher), deadline);
    }, cipher => linearRefs(read(cipher)), disconnectId);
  }
  async function recoverRotation(owner: string, provider: GoogleWorkspaceProvider, target?: { id: string; disconnect: boolean }) {
    const claim = await store.claimLinearRecovery(owner, target);
    if (!claim) return false;
    const { id, revision } = claim;
    const disconnect = target?.disconnect ?? false;
    const key = `grant:${id}`;
    let recorded = false;
    try {
      const refresh = provider.oauth.refreshLinear;
      if (!refresh) throw new GoogleWorkspaceOAuthError("unavailable");
      const credential = linearGrant(owner, id, claim.encrypted);
      if (!await store.canRetryLinearRotation(owner, id, revision)) throw new GoogleWorkspaceOAuthError("unavailable");
      const updated = await refresh(credential, undefined, {
        issued: async grant => {
          await store.recordLinearRotation(owner, id, revision, encrypt("linear", grant, owner, key), linearRefs(grant), disconnect);
          recorded = true;
        },
      });
      // Disconnect and deletion only need the sealed pair. Never reactivate it.
      if (!disconnect && !await store.refresh(owner, "linear", id, revision, encrypt("linear", updated, owner, key),
        updated.scopes, linearRefs(updated))) throw new GoogleWorkspaceOAuthError("unavailable");
      return true;
    } catch (error: unknown) {
      // A sealed pair without read scope is still sufficient for revocation.
      if (disconnect && recorded && error instanceof GoogleWorkspaceOAuthError) return true;
      throw error;
    } finally {
      if (recorded) await store.releaseRefresh(owner, "linear", id, revision);
      else await store.pauseLinearRotation(owner, id, revision);
    }
  }
  async function retireLinear(owner: string, id: string, provider: GoogleWorkspaceProvider, signal: AbortSignal,
    disconnect = false) {
    const revoked: string[] = []; // Scoped to one bounded retirement batch.
    await store.retireLinear(owner, id, async (current, previous) => {
      const active = linearGrant(owner, id, current);
      const old = linearGrant(owner, id, previous);
      if (!("refreshToken" in active) || !("refreshToken" in old) || !provider.oauth.revoke) throw new GoogleWorkspaceOAuthError();
      // Do not revoke a reissued token or risk an overlapping active grant.
      if (timingSafeStringEquals(old.refreshToken, active.refreshToken)
        || revoked.some(token => timingSafeStringEquals(old.refreshToken, token))) return true;
      if (!disconnect && timingSafeStringEquals(old.accessToken, active.accessToken)) return false;
      signal.throwIfAborted();
      await provider.oauth.revoke(old, signal);
      revoked.push(old.refreshToken);
      return true;
    }, disconnect);
  }
  async function requireEnabled(owner: string, service: WorkspaceOAuthService) {
    const provider = providers[service];
    if (!provider || !await isEnabled(owner, service)) throw new GoogleWorkspaceOAuthError("unavailable");
    return provider;
  }
  async function ownerConsent(owner: string, state: string, family: WorkspaceOAuthFamily) {
    const stateHash = hash(WorkspaceState.parse(state));
    const key = `state:${stateHash}`;
    const row = await store.inspectConsent(stateHash, owner, new Date(now()));
    if (!row || row.owner !== owner) throw new GoogleWorkspaceOAuthError("consent_required");
    const attempt = statePayload.parse(decrypt(family, row.encrypted, owner, key));
    if (workspaceOAuthFamily(attempt.service) !== family) throw new GoogleWorkspaceOAuthError("consent_required");
    const provider = await requireEnabled(owner, attempt.service);
    return { stateHash, key, row, attempt, provider };
  }
  async function activeGrant(owner: string, service: WorkspaceOAuthService, id: string, allowPendingIdentity = false) {
    const row = await store.getGrant(owner, service, id);
    if (!row || row.revoking || row.lostRotation
      || (row.status !== "active" && !(allowPendingIdentity && row.status === "expired" && row.identityPending))) {
      throw new GoogleWorkspaceOAuthError("consent_required");
    }
    if (row.refreshing) throw new GoogleWorkspaceOAuthError("unavailable");
    return row;
  }
  async function readGrant(owner: string, service: WorkspaceOAuthService, id: string, refresh = false,
    signal?: AbortSignal, action?: GoogleWorkspaceActionInput) {
    const provider = await requireEnabled(owner, service);
    const row = await activeGrant(owner, service, id, true);
    const key = `grant:${id}`;
    const family = workspaceOAuthFamily(service);
    const credential = WorkspaceCredentialsSchema.parse(decrypt(family, row.encrypted, owner, key));
    if ((service === "slack" || service === "discord" || service === "github" || service === "notion" || service === "jira" || service === "dropbox" || service === "box" || service === "zendesk" || service === "asana" || service === "intercom" || service === "airtable" || service === "clickup" || service === "todoist" || service === "hubspot" || service === "stripe" || service === "xero_accounting_api" || service === "quickbooks" || service === "zoom" || service === "twitter")
      && (!("subject" in credential) || credential.subject !== row.subject)) {
      throw new GoogleWorkspaceOAuthError("consent_required");
    }
    if (action) provider.checkAction?.(credential, action);
    if (row.identityPending && !provider.oauth.validateRefreshed) throw new GoogleWorkspaceOAuthError("consent_required");
    const fresh = !("expiresAt" in credential) || credential.expiresAt > now() + 30_000;
    if (!row.identityPending && !refresh && fresh) return { credential, revision: row.revision, subject: row.subject, provider };
    signal?.throwIfAborted();
    const exclusiveRefresh = service === "linear" || service === "discord" || service === "notion" || service === "jira" || service === "dropbox" || service === "box" || service === "zendesk" || service === "asana" || service === "airtable" || service === "todoist" || service === "hubspot" || service === "stripe" || service === "xero_accounting_api" || service === "quickbooks" || service === "zoom" || service === "twitter" || (service === "github" && "refreshToken" in credential);
    const refreshLinear = service === "linear" ? provider.oauth.refreshLinear : undefined;
    if (service === "linear" && !refreshLinear) throw new GoogleWorkspaceOAuthError("unavailable");
    if (service === "linear") await recoverIssue(owner, provider);
    const revision = exclusiveRefresh ? await store.beginRefresh(owner, service, id, row.revision) : row.revision;
    if (!revision) throw new GoogleWorkspaceOAuthError("unavailable");
    if (provider.oauth.validateRefreshed && !exclusiveRefresh) throw new GoogleWorkspaceOAuthError("unavailable");
    let saved = false;
    let outcomeKnown = !refreshLinear;
    let updated: WorkspaceCredentials | undefined;
    const resumeIdentityCheck = row.identityPending && fresh;
    let pendingSaved = resumeIdentityCheck;
    try {
      // A caller disconnect must not interrupt a refresh while other operations wait for the lease.
      const caller = exclusiveRefresh ? undefined : signal;
      updated = resumeIdentityCheck ? credential : refreshLinear ? await refreshLinear(credential, undefined, {
        canRetry: () => store.canRetryLinearRotation(owner, id, revision),
        declined: () => { outcomeKnown = true; },
        issued: async grant => {
          await store.recordLinearRotation(owner, id, revision, encrypt("linear", grant, owner, key), linearRefs(grant));
          outcomeKnown = true;
        },
      }) : await provider.oauth.refresh(credential, caller);
      if (provider.oauth.validateRefreshed) {
        if (!pendingSaved) {
          if (!await store.savePendingRefresh(owner, service, id, revision, encrypt(family, updated, owner, key))) {
            throw new GoogleWorkspaceOAuthError("unavailable");
          }
          pendingSaved = true;
        }
        await provider.oauth.validateRefreshed(updated, caller);
        if ("expiresAt" in updated && updated.expiresAt <= now()) throw new GoogleWorkspaceOAuthError("unavailable");
      }
      saved = await store.refresh(owner, service, id, revision, encrypt(family, updated, owner, key), updated.scopes,
        service === "linear" ? linearRefs(updated) : undefined);
      if (!saved && family !== "google-workspace") {
        throw new GoogleWorkspaceOAuthError("unavailable");
      }
    } catch (error: unknown) {
      if (error instanceof GoogleWorkspaceOAuthError && error.code === "invalid_grant") {
        await store.markExpired(owner, service, id, revision);
        throw new GoogleWorkspaceOAuthError("consent_required");
      }
      if (!pendingSaved && updated && updated.accessToken !== credential.accessToken) await provider.oauth.discardRotated?.(updated);
      throw error;
    } finally {
      if (exclusiveRefresh && outcomeKnown) await store.releaseRefresh(owner, service, id, revision);
      // Admit recovery without permitting dispatch of the previous credential.
      if (!outcomeKnown) await store.pauseLinearRotation(owner, id, revision);
    }
    const current = await activeGrant(owner, service, id);
    const currentCredential = WorkspaceCredentialsSchema.parse(decrypt(family, current.encrypted, owner, key));
    // A competing refresh can advance the revision of the same provider grant.
    if (!saved && (current.revision === row.revision || current.subject !== row.subject
      || !("refreshToken" in credential) || !("refreshToken" in currentCredential)
      || currentCredential.clientId !== credential.clientId || !timingSafeStringEquals(currentCredential.refreshToken, credential.refreshToken)
      || !("expiresAt" in currentCredential) || currentCredential.expiresAt <= now())) {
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
    zoomDeauthorizationRoutes: options.zoomDeauthorizationRoutes,
    supports: (service: string): service is WorkspaceOAuthService => isWorkspaceOAuthService(service) && !!providers[service],
    eligible: async (owner: string, service: string) => isWorkspaceOAuthService(service) && !!providers[service] && await isEnabled(owner, service),
    listExpiredDiscord: async (owner: string) => providers.discord ? store.listExpiredDiscord(owner) : [],
    async legacyRetired(owner: string, service: string) {
      return isWorkspaceOAuthService(service) && !!providers[service]
        && !!options.isLegacyRetired && await options.isLegacyRetired(owner, service) && await isEnabled(owner, service);
    },
    async start(owner: string, service: WorkspaceOAuthService, accountLabel?: string, redirectUri?: string) {
      const authorizePath = matrixOAuthAuthorizePath(service);
      if (!authorizePath) throw new GoogleWorkspaceOAuthError("unavailable");
      const provider = await requireEnabled(owner, service);
      if (service === "linear") await recoverIssue(owner, provider);
      if (redirectUri !== undefined && redirectUri !== nativeReturn) throw new GoogleWorkspaceOAuthError("consent_required");
      const state = randomBytes(32).toString("base64url");
      const stateHash = hash(state);
      const verifier = randomBytes(32).toString("base64url");
      const timestamp = now();
      const family = workspaceOAuthFamily(service);
      const payload = statePayload.parse({ service, verifier, label: accountLabel, redirectUri });
      await store.saveConsent({ owner, hash: stateHash, encrypted: encrypt(family, payload, owner, `state:${stateHash}`),
        now: new Date(timestamp), expiresAt: new Date(timestamp + 600_000) });
      const url = new URL(authorizePath, origin);
      url.searchParams.set("state", state);
      return url.href;
    },
    async selectionForm(owner: string, state: string, family: ConsentSelectionProvider) {
      const { attempt } = await ownerConsent(owner, state, family);
      if (attempt.zendeskTenant || attempt.intercomRegion) throw new GoogleWorkspaceOAuthError("consent_required");
      return selectionProofFor(family, state);
    },
    async authorize(owner: string, state: string, family: WorkspaceOAuthFamily = "google-workspace",
      form?: { selection: string; proof: string }) {
      const { stateHash, key, row, attempt, provider } = await ownerConsent(owner, state, family);
      if (family === "zendesk" || family === "intercom") {
        if (!form || attempt.zendeskTenant || attempt.intercomRegion) throw new GoogleWorkspaceOAuthError("consent_required");
        verifyProof(form.proof, selectionProofFor(family, state));
        const selected = family === "zendesk" ? { zendeskTenant: ZendeskTenant.parse(form.selection) }
          : { intercomRegion: IntercomRegionSchema.parse(form.selection) };
        const encrypted = encrypt(family, { ...attempt, ...selected }, owner, key);
        if (!await store.bindConsentTenant(stateHash, owner, new Date(now()), row.encrypted, encrypted)) {
          throw new GoogleWorkspaceOAuthError("consent_required");
        }
        const selection = selected.zendeskTenant ?? selected.intercomRegion;
        return { url: provider.oauth.authorize(state, attempt.verifier, selection), proof: proofFor(family, state) };
      }
      return { url: provider.oauth.authorize(state, attempt.verifier), proof: proofFor(family, state) };
    },
    async complete(state: string, proof: string, code?: string, signal?: AbortSignal,
      family: WorkspaceOAuthFamily = "google-workspace", quickBooksRealm?: string) {
      WorkspaceState.parse(state);
      verifyProof(proof, proofFor(family, state));
      const stateHash = hash(state);
      const row = await store.consumeConsent(stateHash, new Date(now()));
      if (!row || !code) return null;
      const attempt = statePayload.parse(decrypt(family, row.encrypted, row.owner, `state:${stateHash}`));
      if (workspaceOAuthFamily(attempt.service) !== family) throw new GoogleWorkspaceOAuthError("consent_required");
      if (attempt.redirectUri !== undefined && attempt.redirectUri !== nativeReturn) throw new GoogleWorkspaceOAuthError("consent_required");
      const provider = await requireEnabled(row.owner, attempt.service);
      const selection = family === "zendesk" ? attempt.zendeskTenant : family === "intercom" ? attempt.intercomRegion : undefined;
      if ((family === "zendesk" || family === "intercom") && !selection) throw new GoogleWorkspaceOAuthError("consent_required");
      const admitted = <T>(work: () => Promise<T>) => admit ? admit(row.owner, work) : work();
      if (attempt.service === "linear") {
        await recoverIssue(row.owner, provider);
        await recoverRotation(row.owner, provider);
      }
      // Leave time for the 10s provider deadline and the commit inside the 30s lease.
      const latestStart = performance.now() + 15_000;
      const lease = attempt.service === "linear" ? await admitted(() => store.reserveLinearExchange(row.owner,
        (id, encrypted) => linearGrant(row.owner, id, encrypted).clientId === provider.oauth.clientId,
      )) : undefined;
      let issued: string | undefined;
      let connection: ConnectedServicesTable;
      try {
        if (lease && performance.now() >= latestStart) throw new GoogleWorkspaceOAuthError("unavailable");
        if (lease && !provider.oauth.exchangeLinear) throw new GoogleWorkspaceOAuthError();
        const result: Awaited<ReturnType<typeof provider.oauth.exchange>> = lease && provider.oauth.exchangeLinear
          ? await provider.oauth.exchangeLinear(code, attempt.verifier, signal, async grant => {
              issued = encrypt("linear", grant, row.owner, "uncommitted");
              await store.recordLinearIssue(row.owner, lease, issued);
            })
          : await provider.oauth.exchange(code, attempt.verifier, signal,
          family === "quickbooks" ? quickBooksRealm : selection);
        if (lease) signal?.throwIfAborted();
        connection = await admitted(async () => {
          await requireEnabled(row.owner, attempt.service);
          return store.connect({ owner: row.owner, service: attempt.service, subject: result.subject, email: result.email,
            label: attempt.label, displayName: result.displayName, scopes: result.credentials.scopes, linearExchange: lease,
            ...(attempt.service === "zoom" ? { consentStartedAt: row.createdAt } : {}),
            linearRefs: lease ? linearRefs(result.credentials) : undefined,
            encrypt: id => encrypt(family, result.credentials, row.owner, `grant:${id}`) });
        });
      } catch (error: unknown) {
        if (lease && issued) await recoverIssue(row.owner, provider, { revision: lease, issued });
        else if (lease) await store.cancelLinearExchange(row.owner, lease);
        throw error;
      }
      if (attempt.service === "linear") {
        // Consent has committed. An outage during old-grant cleanup must not
        // invalidate the replacement or turn a successful callback into a retry.
        await retireLinear(row.owner, connection.id, provider, AbortSignal.timeout(10_000)).catch((error: unknown) => {
          console.warn("[linear] Previous grant cleanup pending", error instanceof Error ? error.name : "UnknownError");
        });
      }
      return { connection, redirectUri: attempt.redirectUri };
    },
    async execute(owner: string, connection: Pick<ConnectedServicesTable, "id" | "user_id" | "service" | "pipedream_account_id">,
      input: Omit<GoogleWorkspaceActionInput, "beforeSend"> & { beforeSend?: (grantRevision: string) => Promise<void> }) {
      if (owner !== connection.user_id || !isWorkspaceOAuthService(connection.service)
        || connection.pipedream_account_id !== workspaceAccountId(connection.id, connection.service)) throw new GoogleWorkspaceOAuthError("consent_required");
      const service = connection.service;
      const { beforeSend, ...action } = input;
      const current = await readGrant(owner, service, connection.id, false, action.signal, action);
      const claim = service === "google_contacts" && input.actionId === "create_contact"
        ? await claimContactCreate(current.subject, input.signal) : undefined;
      const send = (grant: typeof current) => {
        const checkGrant = async () => {
          await requireEnabled(owner, service);
          if ((await activeGrant(owner, service, connection.id)).revision !== grant.revision) throw new GoogleWorkspaceOAuthError("consent_required");
        };
        return grant.provider.action(grant.credential, { ...action, beforeSend: async () => {
          await checkGrant();
          if (beforeSend) {
            await beforeSend(grant.revision);
            // Revocation can start after the approval commits but before its result arrives.
            await checkGrant();
          }
        } });
      };
      try {
        // A slow DB response can outlive the lease. Reserve the full provider deadline before dispatch.
        if (claim && performance.now() >= claim.deadline) throw new GoogleWorkspaceOAuthError("unavailable");
        return await send(current);
      } catch (error: unknown) {
        if (service === "zendesk" && error instanceof GoogleWorkspaceOAuthError && error.code === "access_rejected") {
          const refreshed = await readGrant(owner, service, connection.id, true, input.signal);
          if (isZendeskReadAction(input.actionId)) return send(refreshed);
          // Keep the new credential for later actions. A Core write may have consumed its approval.
          throw new GoogleWorkspaceOAuthError("unavailable");
        }
        if (error instanceof GoogleWorkspaceOAuthError && error.code === "invalid_grant") {
          await store.markExpired(owner, service, connection.id, current.revision);
          throw new GoogleWorkspaceOAuthError("consent_required");
        }
        throw error;
      } finally {
        // A failed release must not turn a successful create into an ambiguous result. The lease will expire.
        await claim?.release().catch((error: unknown) => {
          console.warn("[google-workspace] Contact lease cleanup failed", error instanceof Error ? error.name : "UnknownError");
        });
      }
    },
    async refresh(owner: string, service: WorkspaceOAuthService, id: string, signal?: AbortSignal) {
      if (service === "linear") {
        signal?.throwIfAborted();
        const provider = await requireEnabled(owner, service);
        if (await recoverRotation(owner, provider, { id, disconnect: false })) return;
      }
      await readGrant(owner, service, id, true, signal);
    },
    async indexEarlierLinearGrants() {
      await store.indexEarlierLinearGrants((owner, id, cipher) => linearRefs(linearGrant(owner, id, cipher)));
    },
    async recoverLinearIssue(owner: string) {
      if (!providers.linear) throw new GoogleWorkspaceOAuthError("unavailable");
      await recoverIssue(owner, providers.linear);
    },
    async revoke(owner: string, service: WorkspaceOAuthService, id: string, onUnconfirmed?: () => void) {
      if (service === "linear" && providers.linear) {
        await recoverIssue(owner, providers.linear, undefined, id);
        await recoverRotation(owner, providers.linear, { id, disconnect: true });
      }
      const signal = AbortSignal.timeout(10_000);
      if (service === "linear" && providers.linear) await retireLinear(owner, id, providers.linear, signal, true);
      const provider = providers[service];
      const beforeClaim = await store.getGrant(owner, service, id);
      if (!provider || !beforeClaim) return false;
      const revision = await store.beginRevoke(owner, service, id, beforeClaim.revision);
      if (!revision) return false;
      const row = await store.getGrant(owner, service, id);
      if (!row || row.revision !== revision) return false;
      const family = workspaceOAuthFamily(service);
      const key = `grant:${id}`;
      const stored = WorkspaceCredentialsSchema.parse(decrypt(family, row.encrypted, owner, key));
      if ((service === "github" || service === "dropbox" || service === "box" || service === "zendesk" || service === "intercom" || service === "hubspot" || service === "xero_accounting_api" || service === "quickbooks" || service === "zoom" || service === "twitter") && (!("subject" in stored) || stored.subject !== row.subject)) throw new GoogleWorkspaceOAuthError();
      const credential = provider.oauth.prepareRevocation ? await provider.oauth.prepareRevocation(stored, signal) : stored;
      if (credential && credential.accessToken !== stored.accessToken) {
        try {
          if (!await store.saveRotatedRevocation(owner, service, id, revision, encrypt(family, credential, owner, key))) {
            throw new GoogleWorkspaceOAuthError();
          }
        } catch (error: unknown) {
          await provider.oauth.discardRotated?.(credential);
          throw error;
        }
      }
      let rotationPending = row.revocationRotationPending;
      if (credential) await provider.oauth.revoke?.(credential, signal, {
        get pending() { return rotationPending; },
        async setPending(pending) {
          if (!await store.setRevocationRotationPending(owner, service, id, revision, pending)) {
            throw new GoogleWorkspaceOAuthError("unavailable");
          }
          rotationPending = pending;
        },
        async save(rotated) {
          if (!("subject" in rotated) || rotated.subject !== row.subject
            || !await store.saveRotatedRevocation(owner, service, id, revision, encrypt(family, rotated, owner, key))) {
            throw new GoogleWorkspaceOAuthError("unavailable");
          }
          rotationPending = false;
        },
      });
      const removed = await store.remove(owner, service, id, revision);
      if (removed && service === "linear" && row.lostRotation) onUnconfirmed?.();
      return removed;
    },
  };
}

export type GoogleWorkspaceRuntime = ReturnType<typeof createGoogleWorkspaceRuntime>;
