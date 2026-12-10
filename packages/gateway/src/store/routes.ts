import type { Context, Hono } from "hono";
import { z } from "zod/v4";
import { bodyLimit } from "hono/body-limit";
import { StoreCatalogQuerySchema, StoreError, StoreInstallPlanRequestSchema, StoreInstallStartSchema, StoreListingIdSchema, StoreOrgActionSchema, StoreOrgIdSchema, StoreRatingSetSchema, StoreRestoreSchema, StoreSlugSchema, StoreUninstallSchema, StoreSearchQuerySchema, storeErrorStatus, storeOrgApprovalBlock, type StoreInstallSource } from "@matrix-os/contracts/store";
import { isRequestPrincipalError, mapRequestPrincipalError, requireRequestPrincipal } from "../request-principal.js";
import type { AppGalleryService } from "../app-gallery/service.js";
import { GalleryError } from "../app-gallery/filesystem.js";
import { createStoreCatalogService, type StoreCatalogService } from "./catalog-service.js";
import { createStoreInstallReports, createStorePlatformClient, type StorePlatformClient } from "./platform-client.js";
import { createFeatureGate, type FeatureGate } from "../public-api/feature-gate.js";
import { createStoreGateState, createStoreSwitches, notingPause } from "./feature-gate.js";
import { createStoreInstallApproval, createStoreInstallPlans } from "./install-plan.js";
import { storeIncompatibility } from "./compatibility.js";
import { createStoreInstalled } from "./installed.js";
import type { StoreDrafts } from "./drafts.js";
import { registerStorePublishRoutes } from "./publish-routes.js";
import { createListingAnalyticsReader, type ListingAnalyticsReader } from "./listing-analytics.js";
import { keyringFromEnv } from "./artifact-verify.js";
import { createStoreKillListPoller } from "./kill-list.js";
import { createStoreAppMutationGuard, createStoreUpdates } from "./updates.js";
import { createStoreInstallJobs, type StoreInstallJobs, type StoreInstallJobTiming } from "./install-jobs.js";
import { createStoreCommitLookup, createStoreNamespaceLookup, reconcileInterruptedInstalls, type StoreAppRegistry, type StoreCommitLookup, type StoreNamespaceLookup } from "./community-installer.js";
import { createStoreStagingSweeper } from "./staging.js";
import { starterRelease } from "./scope-digest.js";
import { storeComputerName } from "./computer-name.js";
import { installPlanForClient, installedPageForClient, storeClientShape, updatesPageForClient } from "./client-shape.js";

export interface StoreRouteOptions {
  homePath: string;
  ownerIds?: readonly string[];
  env?: NodeJS.ProcessEnv;
  featureGate?: Pick<FeatureGate, "snapshot">;
  gallery: AppGalleryService;
  /** null: no platform configured (local dev, self-host without a platform). */
  platform?: StorePlatformClient | null;
  /**
   * Reads a publisher listing's analytics from the platform. Absent: built from the environment
   * when `platform` is too, and none when a platform was passed in (or null).
   */
  listingAnalytics?: ListingAnalyticsReader | null;
  catalog?: StoreCatalogService;
  /** The target computer's display name and Matrix version (R-DT-1, R-ER-4). */
  computer?: { name: string; version: string };
  /**
   * The owner database's app registry. Installs and updates create an app's tables through it
   * before the app is published. null or absent: this computer has no owner database, so an app
   * that declares tables is not installed (an app without tables still is).
   */
  appRegistry?: StoreAppRegistry | null;
  installJobTiming?: StoreInstallJobTiming;
  namespaceExists?: StoreNamespaceLookup;
}

/**
 * `ready` resolves once the start-up recovery of interrupted installs has run (it never rejects).
 * `close()` is called from the gateway's shutdown: it stops the kill-list poller and the staging
 * sweeper, and the job runner and drafts accept nothing new.
 */
export interface StoreRuntime { catalog: StoreCatalogService; gallery: AppGalleryService; jobs: StoreInstallJobs; drafts: StoreDrafts; ready: Promise<void>; close(): Promise<void> }

function platformFromEnv(env: NodeJS.ProcessEnv): StorePlatformClient | null {
  const url = env.PLATFORM_INTERNAL_URL;
  if (!url) return null;
  const token = env.MATRIX_SYNC_RUNTIME_TOKEN;
  const handle = env.MATRIX_HANDLE;
  try { return createStorePlatformClient({ url, ...(token && handle ? { machine: { token, handle, ...(env.MATRIX_RUNTIME_SLOT ? { runtimeSlot: env.MATRIX_RUNTIME_SLOT } : {}) } } : {}) }); }
  catch (error) {
    console.warn("[store] Platform catalog misconfigured", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

/** The same platform and machine credential as platformFromEnv; null without both. */
function listingAnalyticsFromEnv(env: NodeJS.ProcessEnv): ListingAnalyticsReader | null {
  const url = env.PLATFORM_INTERNAL_URL;
  const token = env.MATRIX_SYNC_RUNTIME_TOKEN;
  const handle = env.MATRIX_HANDLE;
  if (!url || !token || !handle) return null;
  try { return createListingAnalyticsReader({ url, machine: { token, handle, ...(env.MATRIX_RUNTIME_SLOT ? { runtimeSlot: env.MATRIX_RUNTIME_SLOT } : {}) } }); }
  catch (error) {
    console.warn("[store] Platform analytics misconfigured", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

/** One mapper: auth, validation and misconfiguration never look like a missing listing. */
export function mapStoreError(c: Context, error: unknown): Response {
  if (error instanceof Error && error.name === "BodyLimitError") return c.json({ error: "too_large" }, 413);
  if (isRequestPrincipalError(error)) {
    const mapped = mapRequestPrincipalError(error);
    if (mapped.log) console.error("[store] Principal configuration error", error);
    return c.json(mapped.body, mapped.status);
  }
  if (error instanceof StoreError) {
    if (error.code === "unavailable" || error.code === "busy") console.warn("[store] request failed", error.code, error.internalCause instanceof Error ? error.internalCause.name : "");
    // An org refusal also says what to ask the org for: the validated block and nothing else.
    const block = storeOrgApprovalBlock(error.code, error.detail?.block);
    return c.json({ error: error.code, ...(block ? { block } : {}) }, storeErrorStatus(error.code));
  }
  if (error instanceof GalleryError) {
    const code = error.status === 404 ? "not_found" : error.status === 400 ? "invalid_request" : error.status === 403 ? "forbidden" : error.status === 409 ? "conflict" : "unavailable";
    if (code === "unavailable") console.warn("[store] gallery failure", error.name);
    return c.json({ error: code }, storeErrorStatus(code));
  }
  console.error("[store] Request failed", error instanceof Error ? error.name : "UnknownError");
  return c.json({ error: "unavailable" }, 503);
}

export function registerStoreRoutes(app: Hono, options: StoreRouteOptions): StoreRuntime {
  const env = options.env ?? process.env;
  const featureGate = options.featureGate ?? createFeatureGate({ env });
  const storeState = createStoreGateState(env, featureGate);
  const owners = options.ownerIds ?? [env.MATRIX_USER_ID, env.MATRIX_CLERK_USER_ID].filter((id): id is string => Boolean(id));
  const gallery = options.gallery;
  const platform = options.platform === undefined ? platformFromEnv(env) : options.platform;
  const computer = options.computer ?? { name: storeComputerName(env), version: "unknown" };
  const catalog = options.catalog ?? createStoreCatalogService({ gallery, platform, homePath: options.homePath, computer });

  const smallBody = bodyLimit({ maxSize: 4096, onError: c => c.json({ error: "too_large" }, 413) });
  const UuidSchema = z.uuid();

  async function readBody(c: Context): Promise<unknown> {
    try { return await c.req.json(); }
    catch (error) {
      if (error instanceof SyntaxError) throw new StoreError("invalid_request");
      throw error;
    }
  }
  const authorize = (c: Context): void => {
    const principal = requireRequestPrincipal(c, { isLocalDevelopment: false });
    // No dev fallback: only this home's owner identities may use its Store.
    if (!owners.includes(principal.userId)) throw new StoreError("forbidden");
  };

  app.get("/api/store/flags", async c => {
    try { authorize(c); return c.json({ enabled: await storeState() === "on" }); }
    catch (error) { return mapStoreError(c, error); }
  });

  app.use("/api/store/*", async (c, next) => {
    try {
      authorize(c);
      if (await storeState() !== "on") return c.json({ error: "unavailable" }, 503);
    } catch (error) { return mapStoreError(c, error); }
    await next();
  });

  app.get("/api/store/catalog/home", async c => {
    try { return c.json(await catalog.home()); }
    catch (error) { return mapStoreError(c, error); }
  });

  app.get("/api/store/catalog", async c => {
    try {
      const query = StoreCatalogQuerySchema.safeParse(c.req.query());
      if (!query.success) throw new StoreError("invalid_request");
      return c.json(await catalog.list(query.data));
    } catch (error) { return mapStoreError(c, error); }
  });

  app.get("/api/store/search", async c => {
    try {
      const query = StoreSearchQuerySchema.safeParse(c.req.query());
      if (!query.success) throw new StoreError("invalid_request");
      return c.json(await catalog.search(query.data));
    } catch (error) { return mapStoreError(c, error); }
  });

  app.get("/api/store/listings/:id/reviews", async c => {
    try {
      const id = StoreListingIdSchema.safeParse(c.req.param("id"));
      const cursor = z.string().regex(/^o\d{1,4}$/).optional().safeParse(c.req.query("cursor"));
      if (!id.success || !cursor.success) throw new StoreError("invalid_request");
      if (!platform?.reviews) return c.json({ rating: { average: 0, count: 0 }, items: [], nextCursor: null });
      return c.json(await platform.reviews(id.data, cursor.data));
    } catch (error) { return mapStoreError(c, error); }
  });

  app.put("/api/store/listings/:id/rating", smallBody, async c => {
    try {
      const id = StoreListingIdSchema.safeParse(c.req.param("id"));
      const body = StoreRatingSetSchema.safeParse(await readBody(c));
      if (!id.success || !body.success) throw new StoreError("invalid_request");
      if (!platform?.setRating) throw new StoreError("unavailable");
      return c.json(await platform.setRating(id.data, body.data));
    } catch (error) { return mapStoreError(c, error); }
  });

  // Detail says whether this computer can run the live release (R-ER-4), from the same rule as
  // the install plan, so the page shows what the app needs instead of a Get that would be refused.
  app.get("/api/store/listings/:id", async c => {
    try {
      const id = StoreListingIdSchema.safeParse(c.req.param("id"));
      if (!id.success) throw new StoreError("invalid_request");
      const { minMatrixVersion, ...listing } = await catalog.listing(id.data, true);
      const incompatible = storeIncompatibility(computer, minMatrixVersion);
      return c.json(incompatible ? { ...listing, incompatible } : listing);
    } catch (error) { return mapStoreError(c, error); }
  });

  const plans = createStoreInstallPlans({ computer });
  let keyCache: { at: number; keys: Map<string, string> } | null = null;
  const keyring = async () => {
    if (keyCache && Date.now() - keyCache.at < 10 * 60_000) return keyCache.keys;
    const keys = keyringFromEnv(env);
    // Development pins the platform's ephemeral key; production trusts only bundled and configured keys.
    if (env.NODE_ENV !== "production" && platform?.keys) for (const key of await platform.keys()) keys.set(key.id, key.publicKeyPem);
    keyCache = { at: Date.now(), keys };
    return keys;
  };
  // Restore interrupted app mutations before resuming job polling or accepting new installs.
  // The commit lookup uses the injected env, like namespaceExists; without a database it has no answer (pending).
  // The registry answers on the gateway's own pool when it can; otherwise a connection of its own.
  const registryCommit = options.appRegistry?.hasCommit?.bind(options.appRegistry);
  const commitLookup: StoreCommitLookup | null = registryCommit ? (slug, token) => registryCommit(slug, token)
    : env.DATABASE_URL ? createStoreCommitLookup(env.DATABASE_URL) : null;
  const recovered = reconcileInterruptedInstalls(options.homePath, { committed: commitLookup }).then(result => {
    if (result.restored.length > 0 || result.pending.length > 0) console.warn("[store] interrupted installs", `restored=${result.restored.length}`, `pending=${result.pending.length}`);
  }, (error: unknown) => console.warn("[store] install recovery failed", error instanceof Error ? error.name : "UnknownError"));
  const reports = platform && (platform.recordInstall || platform.recordUninstall)
    ? createStoreInstallReports(options.homePath, platform) : null;
  // `source` is the Store entry point an install was started from; an Undo that brings an app back names none.
  const report = async (listingId: string, installed: boolean, source?: StoreInstallSource): Promise<void> => {
    if (installed ? !platform?.recordInstall : !platform?.recordUninstall) return;
    try { await reports?.enqueue(listingId, installed, source); }
    catch (error) { console.warn("[store] could not queue install report", error instanceof StoreError ? error.code : "UnknownError"); }
  };
  const mutateApp = createStoreAppMutationGuard();
  const namespaceExists = options.namespaceExists ?? (env.DATABASE_URL ? createStoreNamespaceLookup(env.DATABASE_URL) : undefined);
  // Install and publish are runtime switches: the env capability AND the platform's PostHog answer
  // for this computer's owner, off until the platform has answered once (createStoreSwitches).
  const switches = createStoreSwitches({ env, platform, storeState });
  // The org gate (R-OR-2, R-OR-5) is asked again each time: a plan's cached answer starts nothing.
  const approval = createStoreInstallApproval(platform);
  // An install job runs (and, after a restart, resumes) on the org's current answer, not the one it
  // was queued with. Both install paths ask right before their first step that fetches or
  // publishes an app: a starter before the gallery publishes it, a community app before its
  // artifact is downloaded. A community app is asked about once more, by release, right before it
  // is published (`authorize`): an approval can be revoked, or never have covered this release,
  // while it was downloaded, staged and migrated. A refusal or an unreadable policy fails the job
  // with nothing installed. A starter is asked about once more by the gallery itself, with the
  // owner-file lock held, right before it copies (bounded: the lock is held across it): an
  // approval revoked while the publication waited for that lock publishes nothing. The first
  // question stays, so a refusal is known before the wait.
  //
  // A starter downloads nothing, so the platform has no request of its to refuse when installs
  // are paused. Each of its questions therefore also asks the platform for the install switch as
  // it is now (not the answer of up to a minute ago that admitted the install): a definite "off"
  // is `paused`, and no answer is `unavailable`. Nothing is published on either.
  const requireInstallNow = async (): Promise<void> => {
    const state = await switches.current("install");
    if (state === "off") throw new StoreError("paused");
    if (state === "unknown") throw new StoreError("unavailable");
  };
  // The org is asked about a starter by the release and the scope set this computer's bundled
  // catalog declares for it, which is what the install grants from (starterRelease): the platform
  // refuses when its stored release declares another set. A community listing names its release
  // once it is downloaded; before that the live one is judged.
  type StarterListing = { id: string; version: string; worksWith: readonly { id: string; actions: readonly string[] }[] };
  const requireOrgForStarter = (listing: StarterListing): Promise<void> => {
    const release = starterRelease(listing);
    return approval.require(listing.id, release.versionId, "approval_required", release.scopesDigest);
  };
  const withInstallSwitch = async (org: Promise<void>): Promise<void> => {
    // Both are asked at once: the lock may be held, and each is bounded by the platform client.
    const [install, approved] = await Promise.allSettled([requireInstallNow(), org]);
    if (install.status === "rejected") throw install.reason;
    if (approved.status === "rejected") throw approved.reason;
  };
  const authorizeStarter = (listing: StarterListing): Promise<void> => withInstallSwitch(requireOrgForStarter(listing));
  // A community release's last word before it is published, for an install and for an update
  // (asked by the installer with the owner-file lock held, inside the transaction that creates the
  // release's tables). The platform refused nothing after it served the artifact, and staging and
  // a migration take time: the switch is asked for as it is now, with the org's answer for this
  // exact release. `paused` or no answer publishes nothing, and the transaction rolls back.
  const authorizeRelease = (listingId: string, versionId: string, refusal?: "org_approval_required"): Promise<void> =>
    withInstallSwitch(approval.require(listingId, versionId, refusal));
  const jobs = createStoreInstallJobs({
    gallery, authorizeStarter,
    homePath: options.homePath,
    tables: options.appRegistry ?? null,
    namespaceExists,
    recovered, timing: options.installJobTiming, mutateApp,
    // No switch answer yet (a platform outage at the start) is "unknown", not "paused": saved
    // installs wait for the answer instead of being failed.
    canResumeQueued: async () => { const state = await switches.state("install"); return state === "unknown" ? "unknown" : state === "on"; },
    // An install whose commit result was unknown is settled while the gateway runs, too.
    decideCommit: async slug => { await reconcileInterruptedInstalls(options.homePath, { committed: commitLookup, onlyAwaitingCommit: slug }); },
    ...(platform?.artifact ? { community: { homePath: options.homePath, download: async (listingId, signal) => { await approval.require(listingId); return notingPause(switches, "install", () => platform.artifact!(listingId, signal)); }, authorize: signed => authorizeRelease(signed.listingId, signed.versionId), keyring, namespaceExists } } : {}),
    onInstalled: (job, source) => report(job.listingId, true, source),
  });
  const ready = jobs.ready;
  const requireInstallSwitch = async () => { if (!await switches.enabled("install")) throw new StoreError("paused"); };

  app.get("/api/store/orgs", async c => {
    try { return c.json({ items: platform?.orgs ? await platform.orgs() : [] }); }
    catch (error) { return mapStoreError(c, error); }
  });
  app.get("/api/store/orgs/:orgId", async c => {
    try {
      const orgId = StoreOrgIdSchema.safeParse(c.req.param("orgId"));
      if (!orgId.success) throw new StoreError("invalid_request");
      if (!platform?.orgStore) throw new StoreError("unavailable");
      return c.json(await platform.orgStore(orgId.data));
    } catch (error) { return mapStoreError(c, error); }
  });
  app.post("/api/store/orgs/:orgId/actions", smallBody, async c => {
    try {
      const orgId = StoreOrgIdSchema.safeParse(c.req.param("orgId"));
      const action = StoreOrgActionSchema.safeParse(await readBody(c));
      if (!orgId.success || !action.success) throw new StoreError("invalid_request");
      if (!platform?.orgAction) throw new StoreError("unavailable");
      return c.json(await platform.orgAction(orgId.data, action.data));
    } catch (error) { return mapStoreError(c, error); }
  });

  app.post("/api/store/installs/plan", smallBody, async c => {
    try {
      await requireInstallSwitch();
      const body = StoreInstallPlanRequestSchema.safeParse(await readBody(c));
      if (!body.success) throw new StoreError("invalid_request");
      const listing = await catalog.listing(body.data.listingId);
      // Either way the gate is asked about the access this plan shows: a starter's bundled release,
      // or a community listing's scope set (`conflict` when the live release declares another).
      const release = listing.firstParty ? starterRelease(listing) : undefined;
      const org = release ? await approval.decide(listing.id, release.versionId, release.scopesDigest) : await approval.decideShown(listing);
      const plan = plans.create(listing, listing.minMatrixVersion ?? null, org);
      return c.json(installPlanForClient(plan, storeClientShape(c)));
    } catch (error) { return mapStoreError(c, error); }
  });

  app.post("/api/store/installs", smallBody, async c => {
    try {
      await requireInstallSwitch();
      const body = StoreInstallStartSchema.safeParse(await readBody(c));
      if (!body.success) throw new StoreError("invalid_request");
      const stored = plans.take(body.data.planId, body.data.planRevision);
      // The plan's org answer can be minutes old: an approval revoked since then starts nothing,
      // and neither does a community plan whose access the live release no longer declares.
      await (stored.listing.firstParty ? requireOrgForStarter(stored.listing) : approval.requireShown(stored.listing));
      await ready;
      return c.json(await jobs.start(stored, body.data.skipped, body.data.source), 202);
    } catch (error) { return mapStoreError(c, error); }
  });

  const installed = createStoreInstalled({ homePath: options.homePath, gallery, onUninstalled: app => report(app.listingId, false), onRestored: app => report(app.listingId, true) });

  app.get("/api/store/installed", async c => {
    try { return c.json(installedPageForClient({ items: (await installed.list()).slice(0, 100), nextCursor: null, computer: { name: computer.name } }, storeClientShape(c))); }
    catch (error) { return mapStoreError(c, error); }
  });

  app.delete("/api/store/installed/:slug", smallBody, async c => {
    try {
      await requireInstallSwitch();
      const slug = StoreSlugSchema.safeParse(c.req.param("slug"));
      const body = StoreUninstallSchema.safeParse(await readBody(c));
      if (!slug.success || !body.success) throw new StoreError("invalid_request");
      await ready;
      // A publication of this app that waits for its commit result is asked about first: once it
      // is decided the uninstall goes ahead, and while the database cannot answer it is `busy`.
      await jobs.decidePending(slug.data);
      return c.json(await mutateApp(slug.data, () => installed.uninstall(slug.data)));
    } catch (error) { return mapStoreError(c, error); }
  });

  // An update is a new release on this computer: it passes the same org gate as an install, by
  // release, before the app is replaced. The org's refusal has its own code, so My apps can tell
  // "your organization must approve this" from the owner's own permission prompt.
  const updates = createStoreUpdates({
    homePath: options.homePath, platform, keyring, tables: options.appRegistry ?? null, computer,
    authorize: (listingId, versionId) => authorizeRelease(listingId, versionId, "org_approval_required"),
  });
  // `version` is the release the owner saw: a newer one (maybe with more access) asks again.
  // `newAccess` is the added access the owner saw (`service.action`, as GET /api/store/updates lists
  // it): only those actions are approved, so access that became new since then asks again.
  const UpdateSchema = z.strictObject({
    type: z.literal("update"), allowNewAccess: z.boolean(), version: z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/).optional(),
    newAccess: z.array(z.string().regex(/^[a-z0-9_-]{1,64}\.[a-z0-9_-]{1,64}$/)).max(128).optional(),
  });
  // Up to 128 approved actions do not fit the 4 KB default.
  const updateBody = bodyLimit({ maxSize: 32 * 1024, onError: c => c.json({ error: "too_large" }, 413) });

  app.get("/api/store/updates", async c => {
    try {
      const shape = storeClientShape(c);
      // A row kept for an app the catalog gave no release for is new with shape 2.
      return c.json(updatesPageForClient(await updates.list({ pendingWithoutRelease: shape === 2 }), shape));
    }
    catch (error) { return mapStoreError(c, error); }
  });

  app.post("/api/store/installed/:slug/update", updateBody, async c => {
    try {
      await requireInstallSwitch();
      const slug = StoreSlugSchema.safeParse(c.req.param("slug"));
      const body = UpdateSchema.safeParse(await readBody(c));
      if (!slug.success || !body.success) throw new StoreError("invalid_request");
      await ready;
      // An earlier publication of this app that waits for its commit result is asked about first,
      // under the app guard. The update below starts from what that decision left, and answers
      // `busy` while the database still cannot say (createStoreUpdates).
      await jobs.decidePending(slug.data);
      // The platform gates the download too: its `paused` means this computer's allow is out of date.
      try {
        return c.json(await mutateApp(slug.data, () => notingPause(switches, "install", () => updates.update(slug.data, body.data.allowNewAccess, body.data.version, body.data.newAccess))));
      } finally {
        // An update has no job. One that ended with its commit result unknown is asked about
        // again in the background from here, not only at the next request for this app.
        await jobs.watchPending(slug.data);
      }
    } catch (error) { return mapStoreError(c, error); }
  });

  app.post("/api/store/installed/:slug/restore", smallBody, async c => {
    try {
      const slug = StoreSlugSchema.safeParse(c.req.param("slug"));
      const body = StoreRestoreSchema.safeParse(await readBody(c));
      if (!slug.success || !body.success) throw new StoreError("invalid_request");
      await ready;
      await jobs.decidePending(slug.data);
      await mutateApp(slug.data, () => installed.restore(slug.data, body.data.trashPath, body.data.entryId));
      return c.json({ slug: slug.data, restored: true });
    } catch (error) { return mapStoreError(c, error); }
  });

  app.get("/api/store/installs/:jobId", async c => {
    try {
      const id = UuidSchema.safeParse(c.req.param("jobId"));
      if (!id.success) throw new StoreError("invalid_request");
      await ready;
      const job = jobs.get(id.data);
      if (!job) throw new StoreError("not_found");
      return c.json(job);
    } catch (error) { return mapStoreError(c, error); }
  });

  // Publishing (S-B1..S-B6): drafts, privacy check, findings, submit; see publish-routes.ts.
  const listingAnalytics = options.listingAnalytics !== undefined ? options.listingAnalytics : options.platform === undefined ? listingAnalyticsFromEnv(env) : null;
  const drafts = registerStorePublishRoutes(app, { homePath: options.homePath, switches, platform, listingAnalytics, readBody, smallBody, mapStoreError });

  // Kill list (spec 2786): verified against the same pinned keyring as artifacts.
  const killList = platform?.killList ? createStoreKillListPoller({ homePath: options.homePath, fetchList: () => platform.killList!(), keyring }) : null;
  killList?.start();

  // Install staging a crash or restart left behind (a failed install removes its own).
  const stagingSweeper = createStoreStagingSweeper({ homePath: options.homePath });
  stagingSweeper.start();

  return { catalog, gallery, jobs, drafts, ready, close: async () => { killList?.stop(); stagingSweeper.close(); drafts.close(); try { await jobs.close(); } finally { await reports?.close(); } } };
}

export const StoreFlagsResponseSchema = z.strictObject({ enabled: z.boolean() });
