import { StoreCatalogPageSchema, StoreError, StoreListingSchema, StoreSearchPageSchema, StoreReviewPageSchema, StoreRatingSummarySchema, type StoreReviewPage, type StoreRatingSet, type StoreCatalogPage, type StoreCatalogQuery, type StoreListing, type StoreSearchPage, type StoreSearchQuery } from "@matrix-os/contracts/store";

export const STORE_PLATFORM_TIMEOUT_MS = 5_000;
const MAX_RESPONSE_BYTES = 512 * 1024;

export interface StorePlatformClient {
  catalog(query: StoreCatalogQuery): Promise<StoreCatalogPage>;
  listing(id: string): Promise<StoreListing | null>;
  search?(query: StoreSearchQuery): Promise<StoreSearchPage>;
  reviews?(id: string, cursor?: string): Promise<StoreReviewPage>;
  /** Machine-bound calls: need the computer's runtime credential; absent credentials are `unavailable`. */
  setRating?(id: string, body: StoreRatingSet): Promise<{ average: number; count: number }>;
  recordInstall?(listingId: string, source: "search" | "category" | "made_for_you" | "link" | "org" | "other"): Promise<void>;
}

export interface StorePlatformClientOptions {
  url: string;
  /** The computer's machine-bound sync credential (MATRIX_SYNC_RUNTIME_TOKEN), handle and slot. */
  machine?: { token: string; handle: string; runtimeSlot?: string };
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

async function readBounded(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new StoreError("unavailable");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > MAX_RESPONSE_BYTES) { await reader.cancel(); throw new StoreError("unavailable"); }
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

  async function get(path: string, params: Record<string, string | undefined>, missingIsNull: boolean, init?: { method: "PUT" | "POST"; body: unknown }): Promise<unknown | null> {
    const target = new URL(path, base);
    for (const [key, value] of Object.entries(params)) if (value !== undefined) target.searchParams.set(key, value);
    try {
      const headers: Record<string, string> = { accept: "application/json" };
      if (init) {
        if (!options.machine) throw new StoreError("unavailable");
        headers.authorization = `Bearer ${options.machine.token}`;
        headers["content-type"] = "application/json";
      }
      const response = await doFetch(target, { method: init?.method ?? "GET", headers, ...(init ? { body: JSON.stringify(init.body) } : {}), signal: AbortSignal.timeout(timeoutMs), redirect: "error" });
      if (response.status === 403 && init) { await response.body?.cancel(); throw new StoreError("forbidden"); }
      if (response.status === 404 && missingIsNull) { await response.body?.cancel(); return null; }
      if (!response.ok) { await response.body?.cancel(); throw new StoreError("unavailable"); }
      return await readBounded(response);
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
    async recordInstall(listingId, source) {
      const machine = options.machine;
      if (!machine) throw new StoreError("unavailable");
      await get(`/internal/containers/${encodeURIComponent(machine.handle)}/store/installs`, { runtimeSlot: machine.runtimeSlot }, false, { method: "POST", body: { listingId, source } });
    },
    async listing(id) {
      const body = await get(`/api/store/v2/listings/${encodeURIComponent(id)}`, {}, true);
      if (body === null) return null;
      const parsed = StoreListingSchema.safeParse(body);
      if (!parsed.success) throw new StoreError("unavailable", parsed.error);
      return parsed.data;
    },
  };
}
