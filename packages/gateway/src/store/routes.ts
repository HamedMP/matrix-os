import type { Context, Hono } from "hono";
import { z } from "zod/v4";
import { bodyLimit } from "hono/body-limit";
import { StoreCatalogQuerySchema, StoreError, StoreInstallPlanRequestSchema, StoreInstallStartSchema, StoreListingIdSchema, StoreDraftPatchSchema, StoreDraftIdSchema, StoreOrgActionSchema, StoreOrgIdSchema, StoreRatingSetSchema, StoreRestoreSchema, StoreSlugSchema, StoreUninstallSchema, StoreSearchQuerySchema, storeErrorStatus } from "@matrix-os/contracts/store";
import { isRequestPrincipalError, mapRequestPrincipalError, requireRequestPrincipal } from "../request-principal.js";
import type { AppGalleryService } from "../app-gallery/service.js";
import { GalleryError } from "../app-gallery/filesystem.js";
import { createStoreCatalogService, type StoreCatalogService } from "./catalog-service.js";
import { createStorePlatformClient, type StorePlatformClient } from "./platform-client.js";
import { isStoreEnabled, isStoreFlagEnabled } from "./feature-gate.js";
import { createStoreInstallPlans } from "./install-plan.js";
import { createStoreInstalled } from "./installed.js";
import { createStoreDrafts, type StoreDrafts } from "./drafts.js";
import { keyringFromEnv } from "./artifact-verify.js";
import { createStoreUpdates } from "./updates.js";
import { createStoreInstallJobs, type StoreInstallJobs } from "./install-jobs.js";

export interface StoreRouteOptions {
  homePath: string;
  ownerIds?: readonly string[];
  env?: NodeJS.ProcessEnv;
  gallery: AppGalleryService;
  /** null: no platform configured (local dev, self-host without a platform). */
  platform?: StorePlatformClient | null;
  catalog?: StoreCatalogService;
  /** The target computer's display name and Matrix version (R-DT-1, R-ER-4). */
  computer?: () => { name: string; version: string };
}

export interface StoreRuntime { catalog: StoreCatalogService; gallery: AppGalleryService; jobs: StoreInstallJobs; drafts: StoreDrafts }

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
    return c.json({ error: error.code }, storeErrorStatus(error.code));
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
  const owners = options.ownerIds ?? [env.MATRIX_USER_ID, env.MATRIX_CLERK_USER_ID].filter((id): id is string => Boolean(id));
  const gallery = options.gallery;
  const platform = options.platform === undefined ? platformFromEnv(env) : options.platform;
  const catalog = options.catalog ?? createStoreCatalogService({ gallery, platform, homePath: options.homePath });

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

  // swarm-stub: client.flags.get from WS-2. Lets hosts hide the Store entry when the gate is off.
  app.get("/api/store/flags", c => {
    try { authorize(c); return c.json({ enabled: isStoreEnabled(env) }); }
    catch (error) { return mapStoreError(c, error); }
  });

  app.use("/api/store/*", async (c, next) => {
    if (!isStoreEnabled(env)) return c.json({ error: "unavailable" }, 503);
    try { authorize(c); }
    catch (error) { return mapStoreError(c, error); }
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

  app.get("/api/store/listings/:id", async c => {
    try {
      const id = StoreListingIdSchema.safeParse(c.req.param("id"));
      if (!id.success) throw new StoreError("invalid_request");
      return c.json(await catalog.listing(id.data));
    } catch (error) { return mapStoreError(c, error); }
  });

  const plans = createStoreInstallPlans({ computer: options.computer ?? (() => ({ name: env.MATRIX_HANDLE || "This computer", version: "unknown" })) });
  let keyCache: { at: number; keys: Map<string, string> } | null = null;
  const keyring = async () => {
    if (keyCache && Date.now() - keyCache.at < 10 * 60_000) return keyCache.keys;
    const keys = keyringFromEnv(env);
    // Development pins the platform's ephemeral key; production trusts only bundled and configured keys.
    if (env.NODE_ENV !== "production" && platform?.keys) for (const key of await platform.keys()) keys.set(key.id, key.publicKeyPem);
    keyCache = { at: Date.now(), keys };
    return keys;
  };
  const jobs = createStoreInstallJobs({
    gallery,
    homePath: options.homePath,
    ...(platform?.artifact ? { community: { homePath: options.homePath, download: (listingId: string) => platform.artifact!(listingId), keyring } } : {}),
    // Analytics and update offers only (R-MY-3); the installed manifest stays the source of truth.
    onInstalled: job => {
      if (!platform?.recordInstall) return;
      platform.recordInstall(job.listingId, "other").catch((error: unknown) => console.warn("[store] install record failed", error instanceof StoreError ? error.code : "UnknownError"));
    },
  });
  const requireInstallSwitch = () => { if (!isStoreFlagEnabled("matrix_store_install", env)) throw new StoreError("paused"); };

  /** The member's first org gates installs (R-OR-2); no org, no platform or an org failure means no gate. */
  async function orgGateFor(listingId: string) {
    if (!platform?.orgs || !platform.orgGate) return null;
    try {
      const [org] = await platform.orgs();
      if (!org) return null;
      const gate = await platform.orgGate(org.id, listingId);
      return { id: org.id, name: org.name, decision: gate.decision, reasons: gate.reasons };
    } catch (error) {
      if (!(error instanceof StoreError)) throw error;
      return null;
    }
  }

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
      requireInstallSwitch();
      const body = StoreInstallPlanRequestSchema.safeParse(await readBody(c));
      if (!body.success) throw new StoreError("invalid_request");
      const listing = await catalog.listing(body.data.listingId);
      return c.json(plans.create(listing, null, await orgGateFor(listing.id)));
    } catch (error) { return mapStoreError(c, error); }
  });

  app.post("/api/store/installs", smallBody, async c => {
    try {
      requireInstallSwitch();
      const body = StoreInstallStartSchema.safeParse(await readBody(c));
      if (!body.success) throw new StoreError("invalid_request");
      const stored = plans.take(body.data.planId, body.data.planRevision);
      return c.json(jobs.start(stored, body.data.skipped), 202);
    } catch (error) { return mapStoreError(c, error); }
  });

  const installed = createStoreInstalled({ homePath: options.homePath, gallery });
  const computerName = () => (options.computer?.() ?? { name: env.MATRIX_HANDLE || "This computer" }).name;

  app.get("/api/store/installed", async c => {
    try { return c.json({ items: (await installed.list()).slice(0, 100), nextCursor: null, computer: { name: computerName() } }); }
    catch (error) { return mapStoreError(c, error); }
  });

  app.delete("/api/store/installed/:slug", smallBody, async c => {
    try {
      requireInstallSwitch();
      const slug = StoreSlugSchema.safeParse(c.req.param("slug"));
      const body = StoreUninstallSchema.safeParse(await readBody(c));
      if (!slug.success || !body.success) throw new StoreError("invalid_request");
      return c.json(await installed.uninstall(slug.data));
    } catch (error) { return mapStoreError(c, error); }
  });

  const updates = createStoreUpdates({ homePath: options.homePath, platform, keyring });
  // `version` is the release the owner saw: a newer one (maybe with more access) asks again.
  const UpdateSchema = z.strictObject({ type: z.literal("update"), allowNewAccess: z.boolean(), version: z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/).optional() });

  app.get("/api/store/updates", async c => {
    try { return c.json({ items: await updates.list() }); }
    catch (error) { return mapStoreError(c, error); }
  });

  app.post("/api/store/installed/:slug/update", smallBody, async c => {
    try {
      requireInstallSwitch();
      const slug = StoreSlugSchema.safeParse(c.req.param("slug"));
      const body = UpdateSchema.safeParse(await readBody(c));
      if (!slug.success || !body.success) throw new StoreError("invalid_request");
      return c.json(await updates.update(slug.data, body.data.allowNewAccess, body.data.version));
    } catch (error) { return mapStoreError(c, error); }
  });

  app.post("/api/store/installed/:slug/restore", smallBody, async c => {
    try {
      const slug = StoreSlugSchema.safeParse(c.req.param("slug"));
      const body = StoreRestoreSchema.safeParse(await readBody(c));
      if (!slug.success || !body.success) throw new StoreError("invalid_request");
      await installed.restore(slug.data, body.data.trashPath, body.data.entryId);
      return c.json({ slug: slug.data, restored: true });
    } catch (error) { return mapStoreError(c, error); }
  });

  app.get("/api/store/installs/:jobId", c => {
    try {
      const id = UuidSchema.safeParse(c.req.param("jobId"));
      if (!id.success) throw new StoreError("invalid_request");
      const job = jobs.get(id.data);
      if (!job) throw new StoreError("not_found");
      return c.json(job);
    } catch (error) { return mapStoreError(c, error); }
  });

  // ── Publishing (S-B1..S-B3): drafts, privacy check, findings ──
  const drafts = createStoreDrafts({ homePath: options.homePath });
  const draftBody = bodyLimit({ maxSize: 64 * 1024, onError: c => c.json({ error: "too_large" }, 413) });
  const requirePublishSwitch = () => { if (!isStoreFlagEnabled("matrix_store_publish", env)) throw new StoreError("paused"); };
  const draftId = (c: Context) => { const id = StoreDraftIdSchema.safeParse(c.req.param("id")); if (!id.success) throw new StoreError("invalid_request"); return id.data; };
  const CreateDraftSchema = z.strictObject({ type: z.literal("create"), appSlug: StoreSlugSchema });
  const ActionSchema = (type: string) => z.strictObject({ type: z.literal(type) });

  app.get("/api/store/publish/apps", async c => {
    try { return c.json({ items: await drafts.apps() }); }
    catch (error) { return mapStoreError(c, error); }
  });
  app.post("/api/store/drafts", smallBody, async c => {
    try {
      requirePublishSwitch();
      const body = CreateDraftSchema.safeParse(await readBody(c));
      if (!body.success) throw new StoreError("invalid_request");
      return c.json(await drafts.create(body.data.appSlug), 201);
    } catch (error) { return mapStoreError(c, error); }
  });
  app.get("/api/store/drafts/:id", async c => {
    try { return c.json(await drafts.get(draftId(c))); }
    catch (error) { return mapStoreError(c, error); }
  });
  app.patch("/api/store/drafts/:id", draftBody, async c => {
    try {
      requirePublishSwitch();
      const id = draftId(c);
      const body = StoreDraftPatchSchema.safeParse(await readBody(c));
      if (!body.success) throw new StoreError("invalid_request");
      return c.json(await drafts.patch(id, body.data));
    } catch (error) { return mapStoreError(c, error); }
  });
  app.post("/api/store/drafts/:id/scrub", smallBody, async c => {
    try {
      requirePublishSwitch();
      const id = draftId(c);
      if (!ActionSchema("start").safeParse(await readBody(c)).success) throw new StoreError("invalid_request");
      return c.json(await drafts.startScrub(id), 202);
    } catch (error) { return mapStoreError(c, error); }
  });
  app.post("/api/store/drafts/:id/refresh", smallBody, async c => {
    try {
      requirePublishSwitch();
      const id = draftId(c);
      if (!ActionSchema("refresh").safeParse(await readBody(c)).success) throw new StoreError("invalid_request");
      return c.json(await drafts.refresh(id));
    } catch (error) { return mapStoreError(c, error); }
  });
  app.post("/api/store/drafts/:id/submit", smallBody, async c => {
    try {
      requirePublishSwitch();
      const id = draftId(c);
      if (!ActionSchema("submit").safeParse(await readBody(c)).success) throw new StoreError("invalid_request");
      const submit = platform?.submit;
      if (!submit) throw new StoreError("unavailable");
      return c.json(await drafts.submit(id, submission => submit(submission)));
    } catch (error) { return mapStoreError(c, error); }
  });

  app.post("/api/store/drafts/:id/new-version", smallBody, async c => {
    try {
      requirePublishSwitch();
      const id = draftId(c);
      if (!ActionSchema("new_version").safeParse(await readBody(c)).success) throw new StoreError("invalid_request");
      return c.json(await drafts.newVersion(id));
    } catch (error) { return mapStoreError(c, error); }
  });

  app.get("/api/store/publisher/listings", async c => {
    try {
      if (!platform?.publisherListings) return c.json({ items: [] , available: false });
      return c.json({ items: await platform.publisherListings(), available: true });
    } catch (error) { return mapStoreError(c, error); }
  });

  app.delete("/api/store/drafts/:id", smallBody, async c => {
    try {
      requirePublishSwitch();
      const id = draftId(c);
      if (!ActionSchema("discard").safeParse(await readBody(c)).success) throw new StoreError("invalid_request");
      await drafts.discard(id);
      return c.json({ discarded: true });
    } catch (error) { return mapStoreError(c, error); }
  });

  return { catalog, gallery, jobs, drafts };
}

export const StoreFlagsResponseSchema = z.strictObject({ enabled: z.boolean() });
