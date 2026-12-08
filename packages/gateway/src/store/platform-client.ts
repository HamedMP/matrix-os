import { z } from "zod/v4";
import { StoreCatalogPageSchema, StoreError, StoreListingSchema, StoreSearchPageSchema, StoreReviewPageSchema, StorePublisherListingSchema, StoreSignedArtifactSchema, StoreOrgStoreSchema, StoreOrgMembershipSchema, type StoreOrgStore, type StoreOrgAction, StoreKeyringSchema, type StoreSignedArtifact, type StorePublisherListing, type StoreSubmission, StoreRatingSummarySchema, type StoreReviewPage, type StoreRatingSet, type StoreCatalogPage, type StoreCatalogQuery, type StoreSearchPage, type StoreSearchQuery, StoreKillListSchema, type StoreKillList } from "@matrix-os/contracts/store";

export const STORE_PLATFORM_TIMEOUT_MS = 5_000;
const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_ARTIFACT_RESPONSE_BYTES = 12 * 1024 * 1024;

// Older platform versions omit this field. The minimum applies to the live listing version.
const InstallableListingSchema = StoreListingSchema.extend({
  minMatrixVersion: z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/).nullish(),
});
export type InstallableListing = z.infer<typeof InstallableListingSchema>;

export interface StorePlatformClient {
  catalog(query: StoreCatalogQuery): Promise<StoreCatalogPage>;
  listing(id: string): Promise<InstallableListing | null>;
  search?(query: StoreSearchQuery): Promise<StoreSearchPage>;
  reviews?(id: string, cursor?: string): Promise<StoreReviewPage>;
  /** Machine-bound calls: need the computer's runtime credential; absent credentials are `unavailable`. */
  setRating?(id: string, body: StoreRatingSet): Promise<{ average: number; count: number }>;
  recordInstall?(listingId: string, source: "search" | "category" | "made_for_you" | "link" | "org" | "other"): Promise<void>;
  /** The app was uninstalled from this computer: its owner stops being eligible to rate it. */
  recordUninstall?(listingId: string): Promise<void>;
  submit?(submission: StoreSubmission): Promise<{ listingId: string; versionId: string; version: string; reviewRequired: boolean }>;
  publisherListings?(): Promise<StorePublisherListing[]>;
  artifact?(listingId: string): Promise<StoreSignedArtifact>;
  keys?(): Promise<{ id: string; publicKeyPem: string }[]>;
  /** The signed kill list (public); the gateway verifies it before trusting it. */
  killList?(): Promise<StoreKillList>;
  orgs?(): Promise<{ id: string; name: string; role: "admin" | "member" }[]>;
  orgStore?(orgId: string): Promise<StoreOrgStore>;
  orgGate?(orgId: string, listingId: string): Promise<{ decision: "instant" | "approval_required"; risk: "low" | "broad"; reasons: string[] }>;
  orgAction?(orgId: string, action: StoreOrgAction): Promise<unknown>;
}

export interface StorePlatformClientOptions {
  url: string;
  /** The computer's machine-bound sync credential (MATRIX_SYNC_RUNTIME_TOKEN), handle and slot. */
  machine?: { token: string; handle: string; runtimeSlot?: string };
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

async function readBounded(response: Response, maxBytes = MAX_RESPONSE_BYTES): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new StoreError("unavailable");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > maxBytes) { await reader.cancel(); throw new StoreError("unavailable"); }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/**
 * Reads the public Store catalog from the platform. Only paths this module builds are fetched
 * (no user-supplied URL), with a 5 s timeout and redirects refused.
 */
export function createStorePlatformClient(options: StorePlatformClientOptions): StorePlatformClient {
  const base = new URL(options.url);
  if (!["https:", "http:"].includes(base.protocol) || base.username || base.password) throw new StoreError("unavailable");
  const doFetch = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? STORE_PLATFORM_TIMEOUT_MS;

  async function get(path: string, params: Record<string, string | undefined>, missingIsNull: boolean, init?: { method: "PUT" | "POST" | "GET" | "DELETE"; body?: unknown; timeoutMs?: number; maxBytes?: number }): Promise<unknown | null> {
    const target = new URL(path, base);
    for (const [key, value] of Object.entries(params)) if (value !== undefined) target.searchParams.set(key, value);
    try {
      const headers: Record<string, string> = { accept: "application/json" };
      if (init) {
        if (!options.machine) throw new StoreError("unavailable");
        headers.authorization = `Bearer ${options.machine.token}`;
        headers["content-type"] = "application/json";
      }
      const response = await doFetch(target, { method: init?.method ?? "GET", headers, ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}), signal: AbortSignal.timeout(init?.timeoutMs ?? timeoutMs), redirect: "error" });
      if (response.status === 409 && init) { await response.body?.cancel(); throw new StoreError("conflict"); }
      if (response.status === 403 && init) { await response.body?.cancel(); throw new StoreError("forbidden"); }
      if (response.status === 404 && missingIsNull) { await response.body?.cancel(); return null; }
      // Another 4xx on a write is a definite answer (not accepted), unlike a 5xx or a lost reply.
      if (response.status >= 400 && response.status < 500 && init?.method && init.method !== "GET") { await response.body?.cancel(); throw new StoreError(response.status === 429 ? "busy" : response.status === 413 ? "too_large" : "invalid_request"); }
      if (!response.ok) { await response.body?.cancel(); throw new StoreError("unavailable"); }
      return await readBounded(response, init?.maxBytes);
    } catch (error) {
      if (error instanceof StoreError) throw error;
      console.warn("[store] Platform catalog request failed", error instanceof Error ? error.name : "UnknownError");
      throw new StoreError("unavailable", error);
    }
  }

  return {
    async catalog(query) {
      const body = await get("/api/store/v2/catalog", { kind: query.kind, category: query.category, sort: query.sort, cursor: query.cursor }, false);
      const parsed = StoreCatalogPageSchema.safeParse(body);
      if (!parsed.success) throw new StoreError("unavailable", parsed.error);
      return parsed.data;
    },
    async search(query) {
      const body = await get("/api/store/v2/search", { q: query.q, category: query.category, worksWith: query.worksWith?.join(","), match: query.match, cursor: query.cursor }, false);
      const parsed = StoreSearchPageSchema.safeParse(body);
      if (!parsed.success) throw new StoreError("unavailable", parsed.error);
      return parsed.data;
    },
    async reviews(id, cursor) {
      const body = await get(`/api/store/v2/listings/${encodeURIComponent(id)}/reviews`, { cursor }, false);
      const parsed = StoreReviewPageSchema.safeParse(body);
      if (!parsed.success) throw new StoreError("unavailable", parsed.error);
      return parsed.data;
    },
    async setRating(id, rating) {
      const machine = options.machine;
      if (!machine) throw new StoreError("unavailable");
      const body = await get(`/internal/containers/${encodeURIComponent(machine.handle)}/store/listings/${encodeURIComponent(id)}/rating`, { runtimeSlot: machine.runtimeSlot }, false, { method: "PUT", body: rating });
      const parsed = StoreRatingSummarySchema.safeParse(body);
      if (!parsed.success) throw new StoreError("unavailable", parsed.error);
      return parsed.data;
    },
    async submit(submission) {
      const machine = options.machine;
      if (!machine) throw new StoreError("unavailable");
      // R2 put on the platform side is bounded at 30 s; the upload gets the same budget.
      const body = await get(`/internal/containers/${encodeURIComponent(machine.handle)}/store/submissions`, { runtimeSlot: machine.runtimeSlot }, false, { method: "POST", body: submission, timeoutMs: 30_000 });
      const parsed = z.object({ listingId: z.string().max(96), versionId: z.string().max(120), version: z.string().max(16), reviewRequired: z.boolean() }).safeParse(body);
      if (!parsed.success) throw new StoreError("unavailable", parsed.error);
      return parsed.data;
    },
    async artifact(listingId) {
      const machine = options.machine;
      if (!machine) throw new StoreError("unavailable");
      const body = await get(`/internal/containers/${encodeURIComponent(machine.handle)}/store/listings/${encodeURIComponent(listingId)}/artifact`, { runtimeSlot: machine.runtimeSlot }, false, { method: "GET", timeoutMs: 30_000, maxBytes: MAX_ARTIFACT_RESPONSE_BYTES });
      const parsed = StoreSignedArtifactSchema.safeParse(body);
      if (!parsed.success) throw new StoreError("unavailable", parsed.error);
      return parsed.data;
    },
    async killList() {
      const parsed = StoreKillListSchema.safeParse(await get("/api/store/v2/kill-list", {}, false));
      if (!parsed.success) throw new StoreError("unavailable", parsed.error);
      return parsed.data;
    },
    async keys() {
      const parsed = StoreKeyringSchema.safeParse(await get("/api/store/v2/keys", {}, false));
      if (!parsed.success) throw new StoreError("unavailable", parsed.error);
      return parsed.data.keys;
    },
    async orgs() {
      const machine = options.machine;
      if (!machine) throw new StoreError("unavailable");
      const body = await get(`/internal/containers/${encodeURIComponent(machine.handle)}/store/orgs`, { runtimeSlot: machine.runtimeSlot }, false, { method: "GET" });
      const parsed = z.object({ items: z.array(StoreOrgMembershipSchema).max(20) }).safeParse(body);
      if (!parsed.success) throw new StoreError("unavailable", parsed.error);
      return parsed.data.items;
    },
    async orgStore(orgId) {
      const machine = options.machine;
      if (!machine) throw new StoreError("unavailable");
      const body = await get(`/internal/containers/${encodeURIComponent(machine.handle)}/store/orgs/${encodeURIComponent(orgId)}/store`, { runtimeSlot: machine.runtimeSlot }, false, { method: "GET" });
      const parsed = StoreOrgStoreSchema.safeParse(body);
      if (!parsed.success) throw new StoreError("unavailable", parsed.error);
      return parsed.data;
    },
    async orgGate(orgId, listingId) {
      const machine = options.machine;
      if (!machine) throw new StoreError("unavailable");
      const body = await get(`/internal/containers/${encodeURIComponent(machine.handle)}/store/orgs/${encodeURIComponent(orgId)}/store/gate`, { runtimeSlot: machine.runtimeSlot, listingId }, false, { method: "GET" });
      const parsed = z.object({ decision: z.enum(["instant", "approval_required"]), risk: z.enum(["low", "broad"]), reasons: z.array(z.string().max(80)).max(16) }).safeParse(body);
      if (!parsed.success) throw new StoreError("unavailable", parsed.error);
      return parsed.data;
    },
    async orgAction(orgId, action) {
      const machine = options.machine;
      if (!machine) throw new StoreError("unavailable");
      return get(`/internal/containers/${encodeURIComponent(machine.handle)}/store/orgs/${encodeURIComponent(orgId)}/store/actions`, { runtimeSlot: machine.runtimeSlot }, false, { method: "POST", body: action });
    },
    async publisherListings() {
      const machine = options.machine;
      if (!machine) throw new StoreError("unavailable");
      const body = await get(`/internal/containers/${encodeURIComponent(machine.handle)}/store/publisher/listings`, { runtimeSlot: machine.runtimeSlot }, false, { method: "GET" });
      const parsed = z.object({ items: z.array(StorePublisherListingSchema).max(50) }).safeParse(body);
      if (!parsed.success) throw new StoreError("unavailable", parsed.error);
      return parsed.data.items;
    },
    async recordInstall(listingId, source) {
      const machine = options.machine;
      if (!machine) throw new StoreError("unavailable");
      await get(`/internal/containers/${encodeURIComponent(machine.handle)}/store/installs`, { runtimeSlot: machine.runtimeSlot }, false, { method: "POST", body: { listingId, source } });
    },
    async recordUninstall(listingId) {
      const machine = options.machine;
      if (!machine) throw new StoreError("unavailable");
      await get(`/internal/containers/${encodeURIComponent(machine.handle)}/store/listings/${encodeURIComponent(listingId)}/install`, { runtimeSlot: machine.runtimeSlot }, false, { method: "DELETE" });
    },
    async listing(id) {
      const body = await get(`/api/store/v2/listings/${encodeURIComponent(id)}`, {}, true);
      if (body === null) return null;
      const parsed = InstallableListingSchema.safeParse(body);
      if (!parsed.success) throw new StoreError("unavailable", parsed.error);
      return parsed.data;
    },
  };
}
