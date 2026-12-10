import { z } from "zod/v4";
import {
  STORE_CLIENT_SHAPE_CURRENT,
  STORE_CLIENT_SHAPE_HEADER,
  StoreInstallJobSchema,
  StoreSearchPageSchema,
  StorePublishDraftSchema,
  StoreOrgMembershipSchema,
  StoreOrgStoreSchema,
  type StoreOrgAction,
  type StoreOrgApprovalBlock,
  type StoreOrgStore,
  storeOrgApprovalBlock,
  StorePublisherListingSchema,
  StoreListingAnalyticsSchema,
  type StoreListingAnalytics,
  type StorePublisherListing,
  StorePublishableAppSchema,
  type StoreDraftPatch,
  type StorePublishDraft,
  type StorePublishableApp,
  StoreInstalledPageSchema,
  StoreUninstallResultSchema,
  StoreUpdatesPageSchema,
  type StoreInstalledPage,
  type StoreUninstallResult,
  type StoreUpdatesPage,
  StoreReviewPageSchema,
  StoreRatingSummarySchema,
  type StoreReviewPage,
  type StoreRatingSet,
  type StoreSearchPage,
  type StoreSearchQuery,
  StoreInstallPlanSchema,
  type StoreConnectFailure,
  type StoreInstallJob,
  type StoreInstallPlan,
  type StoreInstallStart,
  StoreCatalogPageSchema,
  StoreHomeSchema,
  StoreListingViewSchema,
  isStoreErrorCode,
  type StoreCatalogQuery,
  type StoreConnection,
  type StoreErrorCode,
  type StoreHome,
  type StoreIcon,
  type StoreListingView,
} from "@matrix-os/contracts/store";

/**
 * swarm-stub: client.store from WS-8 over @matrix-os/client (WS-2). Until `packages/client` lands,
 * each host supplies this transport port (Web: gateway fetch; Electron: the runtime ApiClient), the
 * same way Get Started does. Every response is parsed here; nothing unvalidated reaches UI state.
 */
export interface StoreDraftCreateOptions { newVersion?: boolean }

/** The draft-create request a host sends: `newVersion` only when asked for. */
export function storeDraftCreateBody(appSlug: string, options?: StoreDraftCreateOptions): { type: "create"; appSlug: string; newVersion?: true } {
  return { type: "create", appSlug, ...(options?.newVersion ? { newVersion: true as const } : {}) };
}

/**
 * Sent by every host with each Store request to the gateway (`/api/store/*`): the answer shape
 * this client reads (contracts `shape.ts`). The gateway adds newer fields only for a client that
 * sends it; everything it adds stays optional here, so an older gateway's answer is read too.
 */
export const STORE_CLIENT_HEADERS: Readonly<Record<string, string>> = { [STORE_CLIENT_SHAPE_HEADER]: STORE_CLIENT_SHAPE_CURRENT };

/** Where a host put a newly installed app's icon. */
export type StoreAppPlacement = "desktop" | "canvas";

export interface StorePort {
  flags(signal: AbortSignal): Promise<unknown>;
  home(signal: AbortSignal): Promise<unknown>;
  catalog(query: StoreCatalogQuery, signal: AbortSignal): Promise<unknown>;
  search(query: StoreSearchQuery, signal: AbortSignal): Promise<unknown>;
  reviews(listingId: string, cursor: string | undefined, signal: AbortSignal): Promise<unknown>;
  installed(signal: AbortSignal): Promise<unknown>;
  publishApps(signal: AbortSignal): Promise<unknown>;
  /** `newVersion`: start the next version of a listing whose last draft was submitted (79.22). */
  draftCreate(appSlug: string, options?: StoreDraftCreateOptions): Promise<unknown>;
  draftGet(id: string, signal: AbortSignal): Promise<unknown>;
  draftPatch(id: string, patch: StoreDraftPatch): Promise<unknown>;
  draftAction(id: string, action: "scrub" | "refresh" | "discard" | "submit" | "new-version"): Promise<unknown>;
  publisherListings(signal: AbortSignal): Promise<unknown>;
  updates(signal: AbortSignal): Promise<unknown>;
  orgs(signal: AbortSignal): Promise<unknown>;
  orgStore(orgId: string, signal: AbortSignal): Promise<unknown>;
  orgAction(orgId: string, action: StoreOrgAction): Promise<unknown>;
  /** `newAccess`: the added access the owner was shown and allows; nothing else is approved. */
  updateApp(slug: string, allowNewAccess: boolean, version?: string, newAccess?: readonly string[]): Promise<unknown>;
  uninstall(slug: string): Promise<unknown>;
  restore(slug: string, undo: { trashPath: string; entryId: string }): Promise<unknown>;
  setRating(listingId: string, body: StoreRatingSet): Promise<unknown>;
  /** R-BR-9: hands `appGalleryBuildPrompt(q)` to New app (Chat) on this computer. */
  buildWithMatrix(prompt: string): void;
  listing(id: string, signal: AbortSignal): Promise<unknown>;
  /** The live integration inventory (`GET /api/integrations`). */
  connections(signal: AbortSignal): Promise<unknown>;
  iconUrl(icon: StoreIcon): string;
  openApp(path: string, name: string): void;
  installPlan(listingId: string, signal: AbortSignal): Promise<unknown>;
  installStart(body: StoreInstallStart): Promise<unknown>;
  installJob(jobId: string, signal: AbortSignal): Promise<unknown>;
  /**
   * R-IN-3: opens the integration's sign-in (Electron: the system browser through the existing
   * connect flow; Web: a popup) and resolves once a new active connection lands, or with an
   * allowlisted failure. Hosts poll for at most 5 minutes.
   */
  connect(service: string, signal: AbortSignal): Promise<"connected" | StoreConnectFailure>;
  /**
   * R-ER-4: opens the host's system update for the computer this port talks to (Settings → System,
   * where the update is checked, installed and reported). Absent on a host with no such entry
   * point; the Store then keeps the written directions.
   */
  updateSystem?(): void;
  /**
   * R-IN-12 (79.9): place a newly installed app's icon and say where it landed. The announcement
   * names that place; without this method (or when it fails) it only says the app is installed.
   */
  placeInstalledApp?(launchPath: string): Promise<StoreAppPlacement>;
  /**
   * R-IN-12 Undo: remove only the placement `placeInstalledApp` made (its Desktop or Canvas icon; the
   * app stays installed). Hosts implement it with WS-9's placement API; without it there is no Undo.
   */
  removeInstalledPlacement?(launchPath: string, placement: StoreAppPlacement): Promise<void>;
  /** Figma 79.11 row menu "Show on Desktop": place or reveal the app's icon. Absent = no menu entry. */
  showOnDesktop?(launchPath: string): Promise<void>;
  /** Figma 79.19: a live listing's installs by day, sources and latest ratings, where the host can read them. */
  listingAnalytics?(listingId: string, signal: AbortSignal): Promise<unknown>;
}

/**
 * A failed Store request. `code` is only ever an allowlisted Store code. `block` is set on an org
 * refusal (`approval_required` on install, `org_approval_required` on update) that named the org,
 * listing and release: with it the member can ask for that release
 * (`orgAction(block.org.id, { type: "request", listingId, versionId, reason })`).
 */
export class StoreRequestError extends Error {
  override readonly name = "StoreRequestError";
  constructor(readonly code: StoreErrorCode | "unknown" | "offline", readonly block?: StoreOrgApprovalBlock) {
    super(code);
  }
}

export function storeRequestErrorFromBody(status: number, body: unknown): StoreRequestError {
  const fields = typeof body === "object" && body !== null ? body as { error?: unknown; block?: unknown } : {};
  // A block counts only on an org refusal (423) and only when valid; otherwise the code alone stands.
  if (isStoreErrorCode(fields.error)) return new StoreRequestError(fields.error, status === 423 ? storeOrgApprovalBlock(fields.error, fields.block) : undefined);
  return new StoreRequestError(status === 0 ? "offline" : "unknown");
}

const ConnectionsSchema = z.array(z.object({ service: z.string().max(64), status: z.string().max(32) }).loose()).max(500);
const FlagsSchema = z.object({ enabled: z.boolean() });

export interface StoreClient {
  enabled(signal: AbortSignal): Promise<boolean>;
  home(signal: AbortSignal): Promise<StoreHome & { offline?: boolean }>;
  catalog(query: StoreCatalogQuery, signal: AbortSignal): Promise<{ items: StoreListingView[]; nextCursor: string | null; asOf: string; stale: boolean }>;
  listing(id: string, signal: AbortSignal): Promise<StoreListingView>;
  search(query: StoreSearchQuery, signal: AbortSignal): Promise<StoreSearchPage>;
  reviews(listingId: string, cursor: string | undefined, signal: AbortSignal): Promise<StoreReviewPage>;
  installed(signal: AbortSignal): Promise<StoreInstalledPage>;
  publishApps(signal: AbortSignal): Promise<StorePublishableApp[]>;
  draftCreate(appSlug: string, options?: StoreDraftCreateOptions): Promise<StorePublishDraft>;
  draftGet(id: string, signal: AbortSignal): Promise<StorePublishDraft>;
  draftPatch(id: string, patch: StoreDraftPatch): Promise<StorePublishDraft>;
  draftAction(id: string, action: "scrub" | "refresh" | "submit" | "new-version"): Promise<StorePublishDraft>;
  /** null when this computer cannot reach the Store platform (never an empty success). */
  publisherListings(signal: AbortSignal): Promise<StorePublisherListing[] | null>;
  /** null when the host has no analytics (the view then shows the listing's own totals only). */
  listingAnalytics(listingId: string, signal: AbortSignal): Promise<StoreListingAnalytics | null>;
  updates(signal: AbortSignal): Promise<StoreUpdatesPage>;
  orgs(signal: AbortSignal): Promise<{ id: string; name: string; role: "admin" | "member" }[]>;
  orgStore(orgId: string, signal: AbortSignal): Promise<StoreOrgStore>;
  orgAction(orgId: string, action: StoreOrgAction): Promise<unknown>;
  updateApp(slug: string, allowNewAccess: boolean, version?: string, newAccess?: readonly string[]): Promise<{ version: string }>;
  draftDiscard(id: string): Promise<void>;
  uninstall(slug: string): Promise<StoreUninstallResult>;
  restore(slug: string, undo: { trashPath: string; entryId: string }): Promise<void>;
  setRating(listingId: string, body: StoreRatingSet): Promise<{ average: number; count: number }>;
  /** null when the inventory could not be read: callers hide Made for you instead of showing it empty. */
  connections(signal: AbortSignal): Promise<StoreConnection[] | null>;
  installPlan(listingId: string, signal: AbortSignal): Promise<StoreInstallPlan>;
  installStart(body: StoreInstallStart): Promise<StoreInstallJob>;
  installJob(jobId: string, signal: AbortSignal): Promise<StoreInstallJob>;
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new StoreRequestError("unknown");
  return parsed.data;
}

const CatalogViewPageSchema = StoreCatalogPageSchema.extend({ items: z.array(StoreListingViewSchema).max(24) });

export function createStoreClient(port: StorePort): StoreClient {
  // Per client (one per computer), so an offline home never shows another computer's state.
  let lastHome: StoreHome | null = null;
  return {
    async enabled(signal) {
      try { return parse(FlagsSchema, await port.flags(signal)).enabled; }
      catch (error) {
        if (signal.aborted) throw error;
        return false;
      }
    },
    async home(signal) {
      try {
        const home = parse(StoreHomeSchema, await port.home(signal));
        lastHome = home;
        return home;
      } catch (error) {
        // R-ER-1: offline serves the last home from this session, marked stale with its time.
        if (error instanceof StoreRequestError && error.code === "offline" && lastHome) return { ...lastHome, stale: true, offline: true };
        throw error;
      }
    },
    catalog: async (query, signal) => parse(CatalogViewPageSchema, await port.catalog(query, signal)),
    publishApps: async signal => parse(z.object({ items: z.array(StorePublishableAppSchema).max(200) }), await port.publishApps(signal)).items,
    draftCreate: async (slug, options) => parse(StorePublishDraftSchema, await port.draftCreate(slug, options)),
    draftGet: async (id, signal) => parse(StorePublishDraftSchema, await port.draftGet(id, signal)),
    draftPatch: async (id, patch) => parse(StorePublishDraftSchema, await port.draftPatch(id, patch)),
    draftAction: async (id, action) => parse(StorePublishDraftSchema, await port.draftAction(id, action)),
    async publisherListings(signal) {
      const page = parse(z.object({ items: z.array(StorePublisherListingSchema).max(50), available: z.boolean() }), await port.publisherListings(signal));
      return page.available ? page.items : null;
    },
    listingAnalytics: async (listingId, signal) => port.listingAnalytics ? parse(StoreListingAnalyticsSchema, await port.listingAnalytics(listingId, signal)) : null,
    orgs: async signal => parse(z.object({ items: z.array(StoreOrgMembershipSchema).max(20) }), await port.orgs(signal)).items,
    orgStore: async (orgId, signal) => parse(StoreOrgStoreSchema, await port.orgStore(orgId, signal)),
    // A gateway from before `baseRevision` refuses it (strict schema). Taking an approval away is
    // sent once more without it: that can only remove access. Switching one on is not: without the
    // revision a list that is behind could undo another admin's revocation.
    orgAction: async (orgId, action) => {
      try { return await port.orgAction(orgId, action); }
      catch (error) {
        if (!(error instanceof StoreRequestError) || error.code !== "invalid_request" || action.type !== "set_approval" || action.enabled || action.baseRevision === undefined) throw error;
        const { baseRevision: _baseRevision, ...withoutRevision } = action;
        return port.orgAction(orgId, withoutRevision);
      }
    },
    updates: async signal => parse(StoreUpdatesPageSchema, await port.updates(signal)),
    updateApp: async (slug, allow, version, newAccess) => parse(z.object({ version: z.string().max(16) }), await port.updateApp(slug, allow, version, newAccess)),
    draftDiscard: async id => { await port.draftAction(id, "discard"); },
    installed: async signal => parse(StoreInstalledPageSchema, await port.installed(signal)),
    uninstall: async slug => parse(StoreUninstallResultSchema, await port.uninstall(slug)),
    restore: async (slug, undo) => { await port.restore(slug, undo); },
    reviews: async (id, cursor, signal) => parse(StoreReviewPageSchema, await port.reviews(id, cursor, signal)),
    setRating: async (id, body) => parse(StoreRatingSummarySchema, await port.setRating(id, body)),
    search: async (query, signal) => parse(StoreSearchPageSchema, await port.search(query, signal)),
    listing: async (id, signal) => parse(StoreListingViewSchema, await port.listing(id, signal)),
    installPlan: async (listingId, signal) => parse(StoreInstallPlanSchema, await port.installPlan(listingId, signal)),
    // An older gateway refuses the optional `source` (strict schema): the install is retried once without it.
    installStart: async body => {
      try { return parse(StoreInstallJobSchema, await port.installStart(body)); }
      catch (error) {
        if (!(error instanceof StoreRequestError) || error.code !== "invalid_request" || body.type !== "start" || !("source" in body)) throw error;
        const { source: _source, ...withoutSource } = body;
        return parse(StoreInstallJobSchema, await port.installStart(withoutSource));
      }
    },
    installJob: async (jobId, signal) => parse(StoreInstallJobSchema, await port.installJob(jobId, signal)),
    async connections(signal) {
      try {
        return parse(ConnectionsSchema, await port.connections(signal)).map(c => ({ service: c.service, status: c.status }));
      } catch (error) {
        if (signal.aborted) throw error;
        console.warn("[store] Integration inventory unavailable", error instanceof Error ? error.name : "UnknownError");
        return null;
      }
    },
  };
}
