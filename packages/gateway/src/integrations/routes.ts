import { createPostHogConsentRoutes } from "./posthog-consent-routes.js";
import { POSTHOG_REST_REGION, type PostHogConsentBroker, type PostHogRestRegion } from "@matrix-os/contracts/posthog-rest-integration";
import { POSTHOG_OAUTH_SERVICE_ID } from "@matrix-os/contracts/integration-marketplace";
import { FIGMA_DISCONNECT_MESSAGE, FIGMA_DISCONNECT_REQUIRED, FIGMA_SERVICE_ID, FigmaConnectionError } from "@matrix-os/contracts/figma-integration";
import { INTEGRATION_RECONNECT_REQUIRED, nativeMobileTargetPolicy, type NativeMobileTarget } from "@matrix-os/contracts";
import type { GoogleManagedRouteResolver } from '../google-data/runtime/profile-resolution.js';
import { createPipedreamGmailAttemptRoutes, type PipedreamGmailAttemptConfig } from "./pipedream-attempts/routes.js";
import { registerGoogleDataOwnerRoutes } from "../google-data/register-owner-routes.js";
import { isNativeGmailAccount } from "./native-gmail/request.js";
import { createGoogleWorkspaceOAuthRoutes } from "./google-workspace/routes.js";
import { GoogleWorkspaceOAuthError } from "./google-workspace/oauth.js";
import type { GoogleWorkspaceRuntime } from "./google-workspace/runtime.js";
import { retiredWorkspaceServices, RECONNECT_SERVICES, WORKSPACE_RECONNECT } from "./google-workspace/legacy.js";
import { isWorkspaceOAuthService, isWorkspaceAccountId } from "./google-workspace/types.js";
import { createNativeGmailConnectionRoutes } from "./native-gmail/connection-routes.js";
import { createNativeGmailDisconnectRoutes } from "./native-gmail/disconnect-routes.js";
import { createNativeGmailRoutes, type NativeGmailLifecycle } from "./native-gmail/routes.js";
import type { GoogleCollectionAdmission } from "./collection-hook.js";
import { createIntegrationCallHandler } from "./call-handler.js";
import type { IntegrationActionTransports } from "./action-transport.js";
import { integrationStatusAfterGmailRetirement, isLegacyGmailConnection, LEGACY_GMAIL_RECONNECT, type LegacyGmailRetirement } from "./legacy-gmail-retirement.js";
import { getErrorStatusCode } from "./call-outcome.js";
import { Hono, type Context } from "hono";
import type { ServiceDefinition } from "./types.js";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { registerConnectedIntegrationWebhook, type VerifiedConnectedWebhookAdmission } from "./connected-webhook.js";
import { listServices, getService, getServiceByPipedreamApp } from "./registry.js";
import type { PipedreamConnectClient } from "./pipedream.js";
import type { PlatformDb } from "../platform-db.js";
import { isScopedReadCatalogRequest, projectIntegrationCatalog } from "./catalog-projection.js";
import { createIntegrationReadCallRoutes } from "./read-call.js";
import { createJevLabelCallRoutes } from "./jev-label-call.js";
import { connectedAccountMethod, projectConnectedAccount, requiresMatrixReconnect } from "./connection-projection.js";
export { authorizeInternalJevLabels } from "./jev-label-call.js";
export { createGoogleCollectionAdmissionForPlatform } from "../google-data/register-collection-admission.js";

// ---------------------------------------------------------------------------
// Zod schemas
// ---------------------------------------------------------------------------

// Shared bound for every user-facing `label` field. The bodyLimit middleware
// caps the request body at 4KB, but without a per-field cap a single request
// could still stash a ~4KB label into pendingLabels (memory) and the DB
// column. Matching LabelPatchSchema keeps behavior consistent across the
// connect, call, webhook, and patch endpoints -- no schema should accept a
// label the patch endpoint would later reject. trim() strips whitespace
// padding so a value of "    " (100 spaces) still counts as empty.
const LabelField = z.string().trim().min(1).max(100);

const connectBodySchema = (target?: NativeMobileTarget) => z.object({
  service: z.string().min(1),
  region: POSTHOG_REST_REGION.optional(),
  label: LabelField.optional(),
  redirectUri: z.literal(nativeMobileTargetPolicy(target).integrationRedirectUri).optional(),
});

const LabelPatchSchema = z.object({
  label: LabelField,
});



// ---------------------------------------------------------------------------
// Per-action param validation
// ---------------------------------------------------------------------------

export { validateActionParams } from "./parameter-validation.js";
export { executeIntegrationAction, IntegrationActionNotImplementedError } from "./action-execution.js";
export { getErrorStatusCode, getRetryAfterSeconds } from "./call-outcome.js";

// ---------------------------------------------------------------------------
// UUID regex for param validation
// ---------------------------------------------------------------------------

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------------------
// Profile email resolution -- call each service's own API to get the email
// ---------------------------------------------------------------------------

const PROFILE_ENDPOINTS: Record<string, {
  url: string;
  extract: (data: any) => string | undefined;
}> = {
  gmail: {
    url: "https://gmail.googleapis.com/gmail/v1/users/me/profile",
    extract: (d) => d?.emailAddress,
  },
  google_calendar: {
    url: "https://www.googleapis.com/oauth2/v1/userinfo",
    extract: (d) => d?.email,
  },
  google_drive: {
    url: "https://www.googleapis.com/oauth2/v1/userinfo",
    extract: (d) => d?.email,
  },
  github: {
    url: "https://api.github.com/user",
    // GitHub /user.email is null unless the user has a public email; don't
    // fall back to .login because it's a username, not an email, and writing
    // it into account_email is misleading. Returning undefined leaves the
    // column empty -- that's accurate. (Future: call /user/emails and pick
    // the verified primary if we want fuller coverage.)
    extract: (d) => d?.email ?? undefined,
  },
  // Slack auth.test cannot return an email; do not spend a proxy credit on it.
  discord: {
    url: "https://discord.com/api/v10/users/@me",
    extract: (d) => d?.email ?? d?.username,
  },
};

async function resolveAccountEmail(
  pipedream: PipedreamConnectClient,
  externalUserId: string,
  accountId: string,
  service: string,
): Promise<string | undefined> {
  const endpoint = PROFILE_ENDPOINTS[service];
  if (!endpoint) return undefined;
  try {
    const result = await pipedream.proxyGet({
      externalUserId,
      accountId,
      url: endpoint.url,
    });
    return endpoint.extract(result);
  } catch (err) {
    console.warn(`[integrations] resolveAccountEmail failed for ${service}:`, err instanceof Error ? err.message : err);
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Route factory
// ---------------------------------------------------------------------------

export interface IntegrationBroadcast {
  (msg: { type: "integration:connected"; service: string; accountLabel: string }): void;
  (msg: { type: "integration:disconnected"; service: string; id: string }): void;
  (msg: { type: "integration:expired"; service: string; id: string; accountLabel: string }): void;
}

export interface IntegrationRoutesOpts extends IntegrationActionTransports, LegacyGmailRetirement {
  googleWorkspace?: GoogleWorkspaceRuntime;
  nativeMobileTarget?: NativeMobileTarget;
  resolveManagedRoute?: GoogleManagedRouteResolver;
  googleCollection?: GoogleCollectionAdmission;
  pipedreamGmailAttempts?: PipedreamGmailAttemptConfig;
  db: PlatformDb;
  nativeGmail?: NativeGmailLifecycle;
  nativeGmailCleanup?: Pick<NativeGmailLifecycle, "revoke">;
  nativeGmailEligible?: (userId: string) => Promise<boolean>;
  webhookSecret: string;
  resolveUserId: (c: Context) => Promise<string | null>;
  authorizeJevLabelCall?: (c: Context) => Promise<boolean>;
  broadcast?: IntegrationBroadcast;
  verifiedConnectedWebhook?: VerifiedConnectedWebhookAdmission;
  mcpPresetBroker?: {
    isServiceAvailable?(serviceId: string): boolean;
    isPostHogRestAvailable?(region: PostHogRestRegion): boolean;
    postHogRestRegion?(userId: string, connectionId: string): Promise<PostHogRestRegion | undefined>;
    postHogConsent?: PostHogConsentBroker;
    refresh?(userId: string, connectionId: string): Promise<string | null>;
    rename?(userId: string, connectionId: string, label: string): Promise<string | null>;
    listConnections(userId: string): Promise<Array<{
      id: string;
      service: string;
      account_label: string;
      account_email: string | null;
      scopes: string[];
      status: string;
      connected_at: Date | string;
      last_used_at: Date | string | null;
    }>>;
    listAvailableActions?(userId: string, serviceId: string): Promise<readonly string[] | null>;
    listAvailableActionParams?(userId: string, serviceId: string): Promise<Record<string, readonly string[]> | null>;
    connect(userId: string, service: ServiceDefinition, label?: string, selection?: { postHogRegion: PostHogRestRegion }): Promise<{ url: string }>;
    call(input: {
      userId: string;
      service: ServiceDefinition;
      actionId: string;
      params?: Record<string, unknown>;
      connectionId?: string;
    }): Promise<unknown>;
    disconnect(userId: string, connectionId: string): Promise<boolean>;
  };
}

function createPendingLabelQueue() {
  // Pending labels from /connect that need to survive the OAuth round-trip.
  // Queued per "externalUserId:appSlug", TTL 10 minutes, capped at 1000 entries.
  const pendingLabels = new Map<string, Array<{ label: string; ts: number }>>();
  const LABEL_TTL_MS = 10 * 60 * 1000;
  const PENDING_MAX = 1000;
  let pendingLabelCount = 0;

  function cleanupPendingQueue(key: string, now = Date.now()): Array<{ label: string; ts: number }> {
    const queue = pendingLabels.get(key) ?? [];
    while (queue.length > 0 && now - queue[0]!.ts > LABEL_TTL_MS) {
      queue.shift();
      pendingLabelCount--;
    }
    if (queue.length === 0) {
      pendingLabels.delete(key);
      return [];
    }
    pendingLabels.set(key, queue);
    return queue;
  }

  function evictOldestPendingLabel(): void {
    let oldestKey: string | null = null;
    let oldestTs = Number.POSITIVE_INFINITY;
    for (const [key, queue] of pendingLabels) {
      const head = queue[0];
      if (head && head.ts < oldestTs) {
        oldestTs = head.ts;
        oldestKey = key;
      }
    }
    if (!oldestKey) return;
    const queue = pendingLabels.get(oldestKey);
    if (!queue || queue.length === 0) {
      pendingLabels.delete(oldestKey);
      return;
    }
    queue.shift();
    pendingLabelCount--;
    if (queue.length === 0) pendingLabels.delete(oldestKey);
  }

  function enqueuePendingLabel(key: string, label: string): void {
    while (pendingLabelCount >= PENDING_MAX) {
      evictOldestPendingLabel();
    }
    const queue = cleanupPendingQueue(key);
    queue.push({ label, ts: Date.now() });
    pendingLabels.set(key, queue);
    pendingLabelCount++;
  }

  function consumePendingLabel(key: string): string | undefined {
    const queue = cleanupPendingQueue(key);
    const entry = queue.shift();
    if (!entry) return undefined;
    pendingLabelCount--;
    if (queue.length === 0) {
      pendingLabels.delete(key);
    } else {
      pendingLabels.set(key, queue);
    }
    return entry.label;
  }

  const pendingLabelCleanup = setInterval(() => {
    const now = Date.now();
    for (const key of pendingLabels.keys()) {
      cleanupPendingQueue(key, now);
    }
  }, 5 * 60 * 1000);
  pendingLabelCleanup.unref();

  return { enqueuePendingLabel, consumePendingLabel };
}

const SyncServiceSchema = z.tuple([z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)]).optional();

export function createIntegrationRoutes(opts: IntegrationRoutesOpts): Hono {
  const ConnectBodySchema = connectBodySchema(opts.nativeMobileTarget);
  const { db, pipedream, nativeGmailTransport, googleWorkspace, webhookSecret, resolveUserId, broadcast, mcpPresetBroker, isLegacyGmailRetired } = opts;
  const legacyAvailable = async (userId: string) => Boolean(pipedream) && !await isLegacyGmailRetired?.(userId);
  const emit = broadcast ?? (() => {});
  const app = new Hono();
  registerGoogleDataOwnerRoutes(app, db, resolveUserId, { resolveManagedRoute: opts.resolveManagedRoute });
  const gmailConnectionOptions = { db, nativeMobileTarget: opts.nativeMobileTarget, resolveUserId,
    isEligible: opts.nativeGmailEligible ?? (async () => false), legacyAvailable, isLegacyGmailRetired };
  if (opts.nativeGmail) app.route("/", createNativeGmailRoutes({ ...gmailConnectionOptions, oauth: opts.nativeGmail, broadcast }));
  else app.route("/", createNativeGmailConnectionRoutes(gmailConnectionOptions));
  if (!opts.nativeGmail && opts.nativeGmailCleanup) app.route("/", createNativeGmailDisconnectRoutes({ db, cleanup: opts.nativeGmailCleanup, resolveUserId, broadcast }));
  if (pipedream && opts.pipedreamGmailAttempts) app.route("/", createPipedreamGmailAttemptRoutes({ db, pipedream,
    isEligible: opts.nativeGmailEligible ?? (async () => false),
    config: opts.pipedreamGmailAttempts, nativeMobileTarget: opts.nativeMobileTarget, resolveUserId, admit: opts.verifiedConnectedWebhook, emit, isLegacyGmailRetired }));
  if (mcpPresetBroker?.postHogConsent) app.route("/", createPostHogConsentRoutes(mcpPresetBroker.postHogConsent, resolveUserId));
  if (googleWorkspace) app.route("/", createGoogleWorkspaceOAuthRoutes({ runtime: googleWorkspace, resolveUserId, broadcast }));
  if (googleWorkspace?.zoomDeauthorizationRoutes) app.route("/", googleWorkspace.zoomDeauthorizationRoutes);
  app.route("/", createIntegrationReadCallRoutes({ db, pipedream, nativeGmailTransport, googleWorkspace, resolveUserId, isLegacyGmailRetired, presetBroker: mcpPresetBroker, googleCollection: opts.googleCollection }));
  app.route("/", createJevLabelCallRoutes({ db, pipedream, nativeGmailTransport, resolveUserId, isLegacyGmailRetired, authorizeInternal: opts.authorizeJevLabelCall }));

  const { enqueuePendingLabel, consumePendingLabel } = createPendingLabelQueue();

  // -----------------------------------------------------------------------
  // Auth helper -- returns userId or sends 401
  // -----------------------------------------------------------------------

  async function requireUser(c: Context): Promise<string | null> {
    const uid = await resolveUserId(c);
    if (!uid) return null;
    return uid;
  }

  // Pipedream webhooks address users by external_user_id, so once we derive a
  // fallback external ID from the platform user ID we must persist it before
  // issuing OAuth/connect or action requests. Otherwise the first webhook for a
  // brand-new production user arrives with `external_user_id = uid` but the DB
  // still has NULL in users.pipedream_external_id, and the webhook is rejected
  // as "Unknown user".
  async function getOrCreateExternalId(uid: string): Promise<string> {
    const user = await db.getUserById(uid);
    if (user?.pipedream_external_id) return user.pipedream_external_id;
    await db.updatePipedreamExternalId(uid, uid);
    return uid;
  }

  // -----------------------------------------------------------------------
  // Ownership helper -- returns the service or sends error
  // -----------------------------------------------------------------------

  async function requireOwnedService(c: Context, id: string, uid: string) {
    if (!UUID_RE.test(id)) return "invalid" as const;
    const svc = await db.getConnectedService(id);
    if (!svc) return null;
    if (svc.user_id !== uid) return "forbidden" as const;
    return svc;
  }

  async function applyExplicitReconnectLabel(
    row: { id: string; inserted: boolean },
    explicitLabel: string | undefined,
  ): Promise<void> {
    if (!explicitLabel || row.inserted) return;
    await db.updateAccountLabel(row.id, explicitLabel);
  }

  // -----------------------------------------------------------------------
  // GET /available -- public, no auth. Enriches Pipedream-hosted fallback logos.
  // -----------------------------------------------------------------------

  const logoCache = new Map<string, string>();
  const LOGO_CACHE_MAX = 200;
  let logosPromise: Promise<void> | null = null;

  function loadLogos(): Promise<void> {
    if (!pipedream) return Promise.resolve();
    if (logosPromise) return logosPromise;
    // The IIFE flips this to true when *every* fetch fails, signaling the
    // outer scope to drop the memoized promise so a later call can retry.
    let allFailed = false;
    const promise = (async () => {
      const services = listServices();
      const results = await Promise.allSettled(
        services.filter(
          (service) => service.connectorKind === "pipedream"
            && service.pipedreamApp
            && !googleWorkspace?.supports(service.id)
            && service.logoUrl.startsWith("https://pipedream.com/"),
        ).map(async (s) => {
          const info = await pipedream.getAppInfo(s.pipedreamApp!);
          if (info?.imgSrc) {
            if (logoCache.size >= LOGO_CACHE_MAX) logoCache.delete(logoCache.keys().next().value!);
            logoCache.set(s.id, info.imgSrc);
          }
        }),
      );
      for (const r of results) {
        if (r.status === "rejected") {
          console.error("[integrations] Logo fetch failed:", r.reason);
        }
      }
      if (results.length > 0 && results.every((r) => r.status === "rejected")) {
        allFailed = true;
      }
    })();
    logosPromise = promise;
    // Clear the memoized promise on total failure (Pipedream down at
    // startup). Identity guard so a stale closure can't clobber a newer
    // in-flight retry that already started.
    promise.then(() => {
      if (allFailed && logosPromise === promise) logosPromise = null;
    });
    return promise;
  }
  // Best-effort startup warm; the IIFE swallows individual errors via
  // Promise.allSettled, so this can't reject -- but attach .catch defensively
  // to satisfy lint and avoid any unhandled-rejection surprises.
  loadLogos().catch((err: unknown) => {
    console.warn("[integrations] Startup logo warm failed:", err instanceof Error ? err.message : String(err));
  });

  async function availableServices(
    c: Context,
    uid: string | null,
    capabilityIdentityFailed: boolean,
    authoritative = false,
    readOnly = false,
  ) {
    const showNativeGmail = !pipedream && Boolean(opts.nativeGmail && nativeGmailTransport)
      && (!authoritative || Boolean(uid && await opts.nativeGmailEligible?.(uid)));
    const candidates = listServices();
    const visible = await Promise.all(candidates.map(async service => Boolean(pipedream || service.connectorKind !== "pipedream"
      || (service.id === "gmail" && showNativeGmail)
      || (googleWorkspace?.supports(service.id) && (!authoritative || (uid && await googleWorkspace.eligible(uid, service.id)))))));
    const services = await projectIntegrationCatalog({
      services: candidates.filter((_service, index) => visible[index]),
      uid,
      capabilityIdentityFailed,
      authoritative,
      readOnly,
      presetBroker: mcpPresetBroker,
      logoUrl: (service) => googleWorkspace?.supports(service.id) && service.logoUrl.startsWith("https://pipedream.com/")
        ? "" : logoCache.get(service.id) || service.logoUrl,
    });
    const stripeOAuth = googleWorkspace?.supports("stripe")
      && (uid ? await googleWorkspace.eligible(uid, "stripe") : !pipedream);
    return c.json(stripeOAuth ? services.map(service => service.id === "stripe" ? { ...service, authType: "oauth" as const } : service) : services);
  }

  app.get("/available", async (c) => {
    let uid: string | null = null;
    let capabilityIdentityFailed = false;
    if (mcpPresetBroker?.listAvailableActions || googleWorkspace?.supports("stripe")) {
      try {
        uid = await resolveUserId(c);
      } catch (err: unknown) {
        capabilityIdentityFailed = true;
        console.warn(
          "[integrations] Optional capability identity resolution failed:",
          err instanceof Error ? err.message : String(err),
        );
      }
    }
    return availableServices(c, uid, capabilityIdentityFailed);
  });

  // Agent capability discovery must resolve the caller's identity. The public
  // catalog cannot do that on the app domain, so it must not drive tool calls.
  app.get("/agent-catalog", async (c) => {
    let uid: string | null;
    try {
      uid = await resolveUserId(c);
    } catch (err: unknown) {
      console.error("[integrations] Capability identity resolution failed:", err);
      return c.json({ error: "Integration capabilities unavailable" }, 503);
    }
    if (!uid) return c.json({ error: "Unauthorized" }, 401);
    return availableServices(c, uid, false, true, isScopedReadCatalogRequest(c));
  });

  // -----------------------------------------------------------------------
  // GET / -- list user's connected services
  // -----------------------------------------------------------------------

  async function savedAccounts(userId: string) {
    const [saved, retiredWorkspace] = await Promise.all([
      db.listConnectedServices(userId, { includeExpiredFor: RECONNECT_SERVICES }), retiredWorkspaceServices(googleWorkspace, userId),
    ]);
    const retiredGmail = saved.some(isLegacyGmailConnection) && !await legacyAvailable(userId);
    return saved.map(account => ({ ...account,
      status: account.status === "expired" || (account.status !== "revoked"
        && retiredWorkspace.includes(account.service) && !isWorkspaceAccountId(account.pipedream_account_id))
        ? INTEGRATION_RECONNECT_REQUIRED : integrationStatusAfterGmailRetirement(account, retiredGmail),
    }));
  }

  async function connectedAccounts(userId: string) {
    const [saved, managed, expired] = await Promise.all([
      savedAccounts(userId), mcpPresetBroker?.listConnections(userId) ?? [], googleWorkspace?.listExpiredDiscord(userId) ?? [],
    ]);
    // A refresh can advance between the two reads. Prefer the non-callable state.
    const recovering = new Set(expired.map(row => row.id));
    return [...saved.filter(row => !recovering.has(row.id)), ...managed, ...expired].map(connection => ({
      ...projectConnectedAccount(connection),
      ...("refresh_pending" in connection && connection.refresh_pending ? { refresh_pending: true } : {}),
    }));
  }

  async function connectedAppServiceIds(userId: string) {
    const accounts = await savedAccounts(userId);
    return new Set(accounts.filter(account => account.status !== INTEGRATION_RECONNECT_REQUIRED).map(account => account.service));
  }

  app.get("/", async (c) => {
    const uid = await requireUser(c);
    if (!uid) return c.json({ error: "Unauthorized" }, 401);
    return c.json(await connectedAccounts(uid));
  });

  // -----------------------------------------------------------------------
  // POST /sync -- sync connected accounts from Pipedream to platform DB
  // Used when webhooks can't reach the gateway (e.g. local dev)
  // -----------------------------------------------------------------------

  app.post("/sync", bodyLimit({ maxSize: 4096 }), async (c) => {
    const uid = await requireUser(c);
    if (!uid) return c.json({ error: "Unauthorized" }, 401);

    const selector = SyncServiceSchema.safeParse(c.req.queries("service"));
    if (!selector.success) return c.json({ error: "Invalid service" }, 400);
    const serviceId = selector.data?.[0];
    const service = serviceId ? getService(serviceId) : undefined;
    if (serviceId && !service) return c.json({ error: "Unknown service" }, 400);

    try {
      if (!pipedream || service?.connectorKind === "mcp_preset" || service?.connectorKind === "managed_oauth") {
        return c.json({ synced: 0, services: await connectedAccounts(uid) });
      }
      const skipLegacyGmail = await isLegacyGmailRetired?.(uid);
      // A scoped refresh after cutover must not query the owner's legacy inventory.
      // A global sync still reconciles services that have not migrated.
      if ((serviceId === "gmail" && skipLegacyGmail)
        || (serviceId && isWorkspaceOAuthService(serviceId) && await googleWorkspace?.legacyRetired(uid, serviceId))) {
        return c.json({ synced: 0, services: await connectedAccounts(uid) });
      }
      const externalId = await getOrCreateExternalId(uid);
      const pdAccounts = await pipedream.listAccounts(externalId);
      const existing = await db.listConnectedServices(uid);
      const existingPdIds = new Set(existing.map((s) => s.pipedream_account_id));

      const retired = await retiredWorkspaceServices(googleWorkspace, uid);
      const newAccounts = pdAccounts.flatMap(acc => {
        const service = getServiceByPipedreamApp(acc.app);
        return !existingPdIds.has(acc.id) && service && !(skipLegacyGmail && service.id === "gmail")
          && !retired.includes(service.id)
          ? [{ ...acc, serviceId: service.id }] : [];
      });

      // Resolve emails for new accounts missing them
      const resolvedEmails = await Promise.all(
        newAccounts.map(async (acc) => {
          if (acc.email) return acc.email;
          return resolveAccountEmail(pipedream, externalId, acc.id, acc.serviceId);
        }),
      );

      // R1 + R3: look up the user-entered label (set in /connect, awaiting
      // OAuth round-trip) instead of hardcoding the service slug, AND only
      // broadcast `integration:connected` for accounts that were actually
      // inserted just now. The previous code emitted unconditionally over
      // newAccounts, so two concurrent /sync calls (e.g. shell polling +
      // webhook arriving) both computed the same newAccounts and both fired
      // the WS event, which triggered the shell to call /sync again. The
      // upsert is idempotent (DB is safe), but the WS noise was real.
      const upserted = await Promise.all(
        newAccounts.map(async (acc, i) => {
          const pendingKey = `${externalId}:${acc.app}`;
          const explicitLabel = consumePendingLabel(pendingKey);
          const label = explicitLabel ?? acc.serviceId;
          const row = await db.connectService({
            userId: uid,
            service: acc.serviceId,
            pipedreamAccountId: acc.id,
            accountLabel: label,
            accountEmail: resolvedEmails[i],
            scopes: [],
          });
          await applyExplicitReconnectLabel(row, explicitLabel);
          return { row, label };
        }),
      );
      for (const { row, label } of upserted) {
        if (row.inserted) {
          emit({ type: "integration:connected", service: row.service, accountLabel: label });
        }
      }
      const synced = upserted.filter((u) => u.row.inserted).length;

      // Consent polling must stay credit-free for existing accounts. Backfill
      // only actual emails from the management inventory, never paid profiles.
      const missingEmail = existing.filter((s) => !s.account_email && !(skipLegacyGmail && isLegacyGmailConnection(s))
        && !retired.includes(s.service) && !isWorkspaceAccountId(s.pipedream_account_id));
      await Promise.all(
        missingEmail.map(async (s) => {
          const conn = pdAccounts.find((a) => a.id === s.pipedream_account_id);
          if (!conn) return;
          const email = z.email().safeParse(conn.email);
          if (email.success) await db.updateAccountEmail(s.id, email.data);
        }),
      );

      return c.json({ synced, services: await connectedAccounts(uid) });
    } catch (err) {
      console.error("[integrations] Sync failed:", err instanceof Error ? err.message : err);
      return c.json({ error: "Failed to sync accounts" }, 502);
    }
  });

  // -----------------------------------------------------------------------
  // POST /connect -- initiate OAuth flow
  // -----------------------------------------------------------------------

  // Shared connection router applies the body limit before selecting either method.
  app.post("/connect", async (c) => {
    const uid = await requireUser(c);
    if (!uid) return c.json({ error: "Unauthorized" }, 401);

    let body: unknown;
    try {
      body = await c.req.json();
    } catch (err: unknown) {
      console.warn("[integrations] Invalid connect JSON:", err instanceof Error ? err.message : String(err));
      return c.json({ error: "Invalid JSON" }, 400);
    }

    const parsed = ConnectBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid request body", details: parsed.error.issues }, 400);
    }

    const { service, label, redirectUri, region } = parsed.data;
    if (region && service !== POSTHOG_OAUTH_SERVICE_ID) return c.json({ error: "Invalid request body" }, 400);
    const def = getService(service);
    if (!def) {
      return c.json({ error: `Unknown service: ${service}` }, 400);
    }

    if (googleWorkspace && isWorkspaceOAuthService(service) && await googleWorkspace.eligible(uid, service)) {
      try {
        return c.json({ url: await googleWorkspace.start(uid, service, label, redirectUri), service });
      } catch (error: unknown) {
        console.warn("[integrations] Workspace connect failed", error instanceof Error ? error.name : "UnknownError");
        return c.json({ error: "Connection unavailable" }, 503);
      }
    }

    if (def.connectorKind === "mcp_preset" || def.connectorKind === "managed_oauth") {
      if (!mcpPresetBroker || mcpPresetBroker.isServiceAvailable?.(service) === false
        || (region && !mcpPresetBroker.isPostHogRestAvailable?.(region))) return c.json({ error: "Service connection unavailable" }, 503);
      try {
        const result = region
          ? await mcpPresetBroker.connect(uid, def, label, { postHogRegion: region })
          : await mcpPresetBroker.connect(uid, def, label);
        return c.json({ url: result.url, service });
      } catch (err) {
        if (service === FIGMA_SERVICE_ID && err instanceof FigmaConnectionError && err.code === FIGMA_DISCONNECT_REQUIRED) {
          return c.json({ error: FIGMA_DISCONNECT_MESSAGE, code: FIGMA_DISCONNECT_REQUIRED }, 409);
        }
        console.error("[integrations] MCP preset connect failed:", err instanceof Error ? err.message : String(err));
        return c.json({ error: "Failed to initiate connection. Please try again." }, 502);
      }
    }
    if (!pipedream || !def.pipedreamApp) return c.json({ error: "Service connection unavailable" }, 503);

    const externalId = await getOrCreateExternalId(uid);

    let connectLinkUrl: string;
    try {
      ({ connectLinkUrl } = await pipedream.createConnectToken(
        externalId,
        redirectUri
          ? { successRedirectUri: redirectUri, errorRedirectUri: redirectUri }
          : undefined,
      ));
    } catch (err) {
      console.error("[integrations] createConnectToken error:", err instanceof Error ? err.message : err);
      return c.json({ error: "Failed to initiate connection. Please try again." }, 502);
    }
    const url = pipedream.getOAuthUrl(connectLinkUrl, def.pipedreamApp);

    if (label) {
      enqueuePendingLabel(`${externalId}:${def.pipedreamApp}`, label);
    }

    return c.json({ url, service });
  });

  // -----------------------------------------------------------------------
  // POST /webhook/connected -- Pipedream webhook (HMAC verified)
  // -----------------------------------------------------------------------

  if (pipedream) registerConnectedIntegrationWebhook(app, { db, pipedream, webhookSecret, emit,
    verifiedConnectedWebhook: opts.verifiedConnectedWebhook, consumePendingLabel, applyExplicitReconnectLabel, isLegacyGmailRetired,
    isLegacyWorkspaceRetired: googleWorkspace?.legacyRetired,
    resolveAccountEmail: (externalUserId,accountId,service) => resolveAccountEmail(pipedream,externalUserId,accountId,service),
  });

  // -----------------------------------------------------------------------
  // POST /call -- proxy API call through Pipedream
  // -----------------------------------------------------------------------

  app.post("/call", bodyLimit({ maxSize: 65536 }), createIntegrationCallHandler({
    db, pipedream, nativeGmailTransport, googleWorkspace, requireUser, mcpPresetBroker, getOrCreateExternalId, consumePendingLabel,
    applyExplicitReconnectLabel, resolveAccountEmail, emit, isLegacyGmailRetired, googleCollection: opts.googleCollection,
  }));

  // -----------------------------------------------------------------------
  // GET /:id/status -- check connection health
  // -----------------------------------------------------------------------

  app.get("/:id/status", async (c) => {
    const uid = await requireUser(c);
    if (!uid) return c.json({ error: "Unauthorized" }, 401);

    const id = c.req.param("id");
    const result = await requireOwnedService(c, id, uid);
    if (result === "invalid") return c.json({ error: "Invalid ID" }, 400);
    if (result === "forbidden") return c.json({ error: "Forbidden" }, 403);
    if (result === null) {
      const managed = (await mcpPresetBroker?.listConnections(uid))?.find(connection => connection.id === id);
      return managed ? c.json(projectConnectedAccount(managed)) : c.json({ error: "Not found" }, 404);
    }

    const connectionMethod = connectedAccountMethod(result);
    const retiredGmail = isLegacyGmailConnection(result) && !await legacyAvailable(uid);
    const retiredWorkspace = result.status !== "revoked" && !isWorkspaceAccountId(result.pipedream_account_id)
      && await googleWorkspace?.legacyRetired(uid, result.service);
    return c.json({
      id: result.id,
      service: result.service,
      status: retiredWorkspace || requiresMatrixReconnect(result) ? INTEGRATION_RECONNECT_REQUIRED : integrationStatusAfterGmailRetirement(result, retiredGmail),
      account_label: result.account_label,
      connected_at: result.connected_at,
      last_used_at: result.last_used_at,
      ...(connectionMethod ? { connection_method: connectionMethod } : {}),
    });
  });

  // -----------------------------------------------------------------------
  // DELETE /:id -- disconnect service
  // -----------------------------------------------------------------------

  app.delete("/:id", bodyLimit({ maxSize: 1024 }), async (c) => {
    const uid = await requireUser(c);
    if (!uid) return c.json({ error: "Unauthorized" }, 401);

    const id = c.req.param("id");
    if (!UUID_RE.test(id)) return c.json({ error: "Invalid ID" }, 400);
    const result = await requireOwnedService(c, id, uid);
    if (result === "invalid") return c.json({ error: "Invalid ID" }, 400);
    if (result === "forbidden") return c.json({ error: "Forbidden" }, 403);

    if (result === null) {
      if (!mcpPresetBroker) return c.json({ error: "Not found" }, 404);
      try {
        const managed = (await mcpPresetBroker.listConnections(uid)).find(connection => connection.id === id);
        if (await mcpPresetBroker.disconnect(uid, id)) {
          if (managed) emit({ type: "integration:disconnected", service: managed.service, id });
          return c.json({ ok: true });
        }
      } catch (err: unknown) {
        console.error("[integrations] MCP preset disconnect error:", err);
        return c.json({ error: "Integration service unavailable" }, 503);
      }
      return c.json({ error: "Not found" }, 404);
    }

    if (isWorkspaceAccountId(result.pipedream_account_id)) {
      try {
        let unconfirmed = false;
        if (!googleWorkspace || !isWorkspaceOAuthService(result.service)
          || !await googleWorkspace.revoke(uid, result.service, id, () => { unconfirmed = true; })) {
          return c.json({ error: "Integration unavailable" }, 503);
        }
        emit({ type: "integration:disconnected", service: result.service, id });
        return c.json(unconfirmed ? { ok: true, providerRevocation: "unconfirmed" } : { ok: true });
      } catch (error: unknown) {
        console.warn("[integrations] Workspace disconnect failed", error instanceof Error ? error.name : "UnknownError");
        return c.json({ error: "Failed to revoke with provider" }, 502);
      }
    }
    if (!pipedream || isNativeGmailAccount(result.pipedream_account_id)) return c.json({ error: "Integration unavailable" }, 503);
    try {
      await pipedream.revokeAccount(result.pipedream_account_id);
    } catch (err: unknown) {
      // If the account is already gone at Pipedream (404), proceed to mark
      // the local row as revoked. Otherwise, fail loudly so the credential
      // doesn't dangle: the local row stays active and the user can retry.
      const status = getErrorStatusCode(err);
      if (status !== 404) {
        console.error("[integrations] revokeAccount error:", err);
        return c.json({ error: "Failed to revoke with provider" }, 502);
      }
      console.warn("[integrations] revokeAccount 404 -- already gone at provider, continuing");
    }

    await db.disconnectService(id);

    emit({ type: "integration:disconnected", service: result.service, id });

    return c.json({ ok: true });
  });

  // -----------------------------------------------------------------------
  // PATCH /:id -- rename a connected account (UI2 fix). Only the label
  // field is mutable through this endpoint; identity, service, and email
  // are immutable post-connect.
  // -----------------------------------------------------------------------

  app.patch("/:id", bodyLimit({ maxSize: 1024 }), async (c) => {
    const uid = await requireUser(c);
    if (!uid) return c.json({ error: "Unauthorized" }, 401);

    const id = c.req.param("id");
    const result = await requireOwnedService(c, id, uid);
    if (result === "invalid") return c.json({ error: "Invalid ID" }, 400);
    if (result === "forbidden") return c.json({ error: "Forbidden" }, 403);

    let body: unknown;
    try {
      body = await c.req.json();
    } catch (err: unknown) {
      console.warn("[integrations] Invalid label JSON:", err instanceof Error ? err.message : String(err));
      return c.json({ error: "Invalid JSON" }, 400);
    }

    const parsed = LabelPatchSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid request body", details: parsed.error.issues }, 400);
    }

    const { label } = parsed.data;
    try {
      if (!result) {
        const service = await mcpPresetBroker?.rename?.(uid, id, label);
        return service ? c.json({ id, account_label: label, service }) : c.json({ error: "Not found" }, 404);
      }
      await db.updateAccountLabel(id, label);
    } catch (err) {
      console.error("[integrations] updateAccountLabel failed:", err instanceof Error ? err.message : err);
      return c.json({ error: "Failed to update label" }, 500);
    }

    return c.json({ id, account_label: label, service: result.service });
  });

  // -----------------------------------------------------------------------
  // POST /:id/refresh -- force token refresh
  // -----------------------------------------------------------------------

  app.post("/:id/refresh", bodyLimit({ maxSize: 1024 }), async (c) => {
    const uid = await requireUser(c);
    if (!uid) return c.json({ error: "Unauthorized" }, 401);

    const id = c.req.param("id");
    const result = await requireOwnedService(c, id, uid);
    if (result === "invalid") return c.json({ error: "Invalid ID" }, 400);
    if (result === "forbidden") return c.json({ error: "Forbidden" }, 403);
    if (result === null) {
      try {
        const service = await mcpPresetBroker?.refresh?.(uid, id);
        return service ? c.json({ id, status: "active", service }) : c.json({ error: "Not found" }, 404);
      } catch (error: unknown) {
        console.warn("[integrations] managed refresh failed", error instanceof Error ? error.name : "unknown");
        return c.json({ error: "Connection unavailable" }, 502);
      }
    }
    if (result.status === "revoked") return c.json({ error: "Not found" }, 404);
    if (isLegacyGmailConnection(result) && await isLegacyGmailRetired?.(uid)) return c.json(LEGACY_GMAIL_RECONNECT, 409);

    if (requiresMatrixReconnect(result)) return c.json({ error: "Reconnect with Matrix" }, 409);

    // Keep retired legacy grants available only for explicit owner revocation.
    if (!isWorkspaceAccountId(result.pipedream_account_id) && await googleWorkspace?.legacyRetired(uid, result.service)) {
      return c.json(WORKSPACE_RECONNECT, 409);
    }

    // Enabled native refresh is handled above; rollback must not report a fake refresh.
    if (isWorkspaceAccountId(result.pipedream_account_id)) {
      if (!googleWorkspace || !isWorkspaceOAuthService(result.service)) return c.json({ error: "Connection unavailable" }, 503);
      try {
        await googleWorkspace.refresh(uid, result.service, id, c.req.raw.signal);
        return c.json({ id, status: "active", service: result.service });
      } catch (error: unknown) {
        if (error instanceof GoogleWorkspaceOAuthError && error.code === "consent_required") return c.json(WORKSPACE_RECONNECT, 409);
        console.warn("[integrations] Workspace refresh failed", error instanceof Error ? error.name : "UnknownError");
        return c.json({ error: "Connection unavailable" }, 502);
      }
    }
    if (!pipedream || isNativeGmailAccount(result.pipedream_account_id)) return c.json({ error: "Connection unavailable" }, 503);

    // Pipedream handles token refresh automatically.
    // We update status to active in case it was marked expired.
    if (!await db.refreshLegacyService(result)) return c.json({ error: "Connection changed" }, 409);

    return c.json({ id, status: "active", service: result.service });
  });

  // -----------------------------------------------------------------------
  // User Apps -- CRUD + integration manifest validation
  // -----------------------------------------------------------------------

  const SAFE_SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

  const CreateAppBodySchema = z.object({
    name: z.string().min(1).max(100),
    slug: z.string().regex(SAFE_SLUG, "Slug must be lowercase alphanumeric with hyphens"),
    description: z.string().max(500).optional(),
    integrations: z.object({
      required: z.array(z.string()).optional(),
      optional: z.array(z.string()).optional(),
    }).optional(),
  });

  app.get("/apps", async (c) => {
    const uid = await requireUser(c);
    if (!uid) return c.json({ error: "Unauthorized" }, 401);

    const apps = await db.listUserApps(uid);
    return c.json(apps);
  });

  app.get("/apps/:appId", async (c) => {
    const uid = await requireUser(c);
    if (!uid) return c.json({ error: "Unauthorized" }, 401);

    const appId = c.req.param("appId");
    if (!UUID_RE.test(appId)) return c.json({ error: "Invalid app ID" }, 400);

    const userApp = await db.getUserApp(appId);
    if (!userApp) return c.json({ error: "Not found" }, 404);
    if (userApp.user_id !== uid) return c.json({ error: "Forbidden" }, 403);

    // Enrich with integration status
    const connectedIds = await connectedAppServiceIds(uid);
    const required = userApp.services_used;
    const missing = required.filter((s) => !connectedIds.has(s));

    return c.json({
      ...userApp,
      integration_status: {
        connected: required.filter((s) => connectedIds.has(s)),
        missing,
        ready: missing.length === 0,
      },
    });
  });

  app.post("/apps", bodyLimit({ maxSize: 8192 }), async (c) => {
    const uid = await requireUser(c);
    if (!uid) return c.json({ error: "Unauthorized" }, 401);

    let body: unknown;
    try {
      body = await c.req.json();
    } catch (err: unknown) {
      console.warn("[integrations] Invalid app JSON:", err instanceof Error ? err.message : String(err));
      return c.json({ error: "Invalid JSON" }, 400);
    }

    const parsed = CreateAppBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid request body", details: parsed.error.issues }, 400);
    }

    const { name, slug, description, integrations } = parsed.data;

    // Validate integration manifest against service registry
    const allServices = new Set([
      ...(integrations?.required ?? []),
      ...(integrations?.optional ?? []),
    ]);
    const unknownServices: string[] = [];
    for (const svcId of allServices) {
      if (!getService(svcId)) {
        unknownServices.push(svcId);
      }
    }
    if (unknownServices.length > 0) {
      return c.json({
        error: "Unknown services in integration manifest",
        unknown_services: unknownServices,
        available: listServices().map((s) => s.id),
      }, 400);
    }

    // services_used = required services (the ones the app depends on)
    const servicesUsed = integrations?.required ?? [];

    const userApp = await db.createUserApp({
      userId: uid,
      name,
      slug,
      description,
      servicesUsed,
    });

    // Check which required services are already connected
    const connectedIds = await connectedAppServiceIds(uid);
    const missing = servicesUsed.filter((s) => !connectedIds.has(s));

    return c.json({
      ...userApp,
      integration_status: {
        connected: servicesUsed.filter((s) => connectedIds.has(s)),
        missing,
        ready: missing.length === 0,
      },
    }, 201);
  });

  return app;
}
