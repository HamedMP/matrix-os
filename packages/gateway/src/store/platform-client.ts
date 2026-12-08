import { StoreCatalogPageSchema, StoreError, StoreListingSchema, StoreSearchPageSchema, type StoreCatalogPage, type StoreCatalogQuery, type StoreListing, type StoreSearchPage, type StoreSearchQuery } from "@matrix-os/contracts/store";

export const STORE_PLATFORM_TIMEOUT_MS = 5_000;
const MAX_RESPONSE_BYTES = 512 * 1024;

export interface StorePlatformClient {
  catalog(query: StoreCatalogQuery): Promise<StoreCatalogPage>;
  listing(id: string): Promise<StoreListing | null>;
  search?(query: StoreSearchQuery): Promise<StoreSearchPage>;
}

export interface StorePlatformClientOptions {
  url: string;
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

  async function get(path: string, params: Record<string, string | undefined>, missingIsNull: boolean): Promise<unknown | null> {
    const target = new URL(path, base);
    for (const [key, value] of Object.entries(params)) if (value !== undefined) target.searchParams.set(key, value);
    try {
      const response = await doFetch(target, { method: "GET", headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs), redirect: "error" });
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
    async listing(id) {
      const body = await get(`/api/store/v2/listings/${encodeURIComponent(id)}`, {}, true);
      if (body === null) return null;
      const parsed = StoreListingSchema.safeParse(body);
      if (!parsed.success) throw new StoreError("unavailable", parsed.error);
      return parsed.data;
    },
  };
}
