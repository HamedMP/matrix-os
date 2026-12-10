import type { Context, Hono, MiddlewareHandler } from "hono";
import { z } from "zod/v4";
import { bodyLimit } from "hono/body-limit";
import { StoreAnalyticsDaysSchema, StoreDraftIdSchema, StoreDraftPatchSchema, StoreError, StoreListingIdSchema, StoreSlugSchema } from "@matrix-os/contracts/store";
import { listingAnalyticsForClient, storeClientShape } from "./client-shape.js";
import { createStoreDrafts, type StoreDrafts } from "./drafts.js";
import { notingPause, type StoreSwitches } from "./feature-gate.js";
import type { ListingAnalyticsReader } from "./listing-analytics.js";
import type { StorePlatformClient } from "./platform-client.js";

/**
 * Publishing routes (spec 2786 S-B1..S-B6): owner-built apps, drafts with the privacy check and
 * findings, submit and new versions, and the creator's listings. Registered by registerStoreRoutes
 * after its owner-auth middleware, so every route here is owner-only.
 */
export function registerStorePublishRoutes(app: Hono, deps: {
  homePath: string; switches: StoreSwitches; platform: StorePlatformClient | null;
  /** Reads a listing's analytics from the platform; null or absent on a computer without one. */
  listingAnalytics?: ListingAnalyticsReader | null;
  readBody(c: Context): Promise<unknown>; smallBody: MiddlewareHandler; mapStoreError(c: Context, error: unknown): Response;
}): StoreDrafts {
  const { switches, platform, readBody, smallBody, mapStoreError } = deps;
  const drafts = createStoreDrafts({ homePath: deps.homePath });
  const draftBody = bodyLimit({ maxSize: 64 * 1024, onError: c => c.json({ error: "too_large" }, 413) });
  // The publish runtime switch: env capability AND the platform's PostHog answer (createStoreSwitches).
  const requirePublishSwitch = async () => { if (!await switches.enabled("publish")) throw new StoreError("paused"); };
  const draftId = (c: Context) => { const id = StoreDraftIdSchema.safeParse(c.req.param("id")); if (!id.success) throw new StoreError("invalid_request"); return id.data; };
  // `newVersion`: also start the next version when the app's draft was already submitted (a
  // listing's "New version"). Without it a submitted draft is returned as it is (its timeline).
  const CreateDraftSchema = z.strictObject({ type: z.literal("create"), appSlug: StoreSlugSchema, newVersion: z.boolean().optional() });
  const ActionSchema = (type: string) => z.strictObject({ type: z.literal(type) });

  app.get("/api/store/publish/apps", async c => {
    try { return c.json({ items: await drafts.apps() }); }
    catch (error) { return mapStoreError(c, error); }
  });
  app.post("/api/store/drafts", smallBody, async c => {
    try {
      await requirePublishSwitch();
      const body = CreateDraftSchema.safeParse(await readBody(c));
      if (!body.success) throw new StoreError("invalid_request");
      return c.json(await drafts.create(body.data.appSlug, { newVersion: body.data.newVersion }), 201);
    } catch (error) { return mapStoreError(c, error); }
  });
  app.get("/api/store/drafts/:id", async c => {
    try { return c.json(await drafts.get(draftId(c))); }
    catch (error) { return mapStoreError(c, error); }
  });
  app.patch("/api/store/drafts/:id", draftBody, async c => {
    try {
      await requirePublishSwitch();
      const id = draftId(c);
      const body = StoreDraftPatchSchema.safeParse(await readBody(c));
      if (!body.success) throw new StoreError("invalid_request");
      return c.json(await drafts.patch(id, body.data));
    } catch (error) { return mapStoreError(c, error); }
  });
  app.post("/api/store/drafts/:id/scrub", smallBody, async c => {
    try {
      await requirePublishSwitch();
      const id = draftId(c);
      if (!ActionSchema("start").safeParse(await readBody(c)).success) throw new StoreError("invalid_request");
      return c.json(await drafts.startScrub(id), 202);
    } catch (error) { return mapStoreError(c, error); }
  });
  app.post("/api/store/drafts/:id/refresh", smallBody, async c => {
    try {
      await requirePublishSwitch();
      const id = draftId(c);
      if (!ActionSchema("refresh").safeParse(await readBody(c)).success) throw new StoreError("invalid_request");
      return c.json(await drafts.refresh(id));
    } catch (error) { return mapStoreError(c, error); }
  });
  app.post("/api/store/drafts/:id/submit", smallBody, async c => {
    try {
      await requirePublishSwitch();
      const id = draftId(c);
      if (!ActionSchema("submit").safeParse(await readBody(c)).success) throw new StoreError("invalid_request");
      const submit = platform?.submit;
      if (!submit) throw new StoreError("unavailable");
      // The platform gates the submission too: its `paused` means this computer's allow is out of date.
      return c.json(await drafts.submit(id, submission => notingPause(switches, "publish", () => submit(submission))));
    } catch (error) { return mapStoreError(c, error); }
  });

  app.post("/api/store/drafts/:id/new-version", smallBody, async c => {
    try {
      await requirePublishSwitch();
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

  // R-PS-3: one of the owner's listings over the last days (30 unless asked), from the platform.
  // A computer with no platform credential answers `unavailable`, never an empty report.
  app.get("/api/store/publisher/listings/:id/analytics", async c => {
    try {
      const id = StoreListingIdSchema.safeParse(c.req.param("id"));
      const asked = c.req.queries("days") ?? [];
      const days = StoreAnalyticsDaysSchema.optional().safeParse(asked[0]);
      if (!id.success || asked.length > 1 || !days.success) throw new StoreError("invalid_request");
      if (!deps.listingAnalytics) throw new StoreError("unavailable");
      return c.json(listingAnalyticsForClient(await deps.listingAnalytics(id.data, days.data, c.req.raw.signal), storeClientShape(c)));
    } catch (error) { return mapStoreError(c, error); }
  });

  app.delete("/api/store/drafts/:id", smallBody, async c => {
    try {
      await requirePublishSwitch();
      const id = draftId(c);
      if (!ActionSchema("discard").safeParse(await readBody(c)).success) throw new StoreError("invalid_request");
      await drafts.discard(id);
      return c.json({ discarded: true });
    } catch (error) { return mapStoreError(c, error); }
  });

  return drafts;
}
