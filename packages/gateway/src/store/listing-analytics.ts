import { StoreError, StoreListingAnalyticsSchema, type StoreListingAnalytics } from "@matrix-os/contracts/store";
import { STORE_SHAPE, STORE_SHAPE_HEADER } from "./platform-client.js";

const TIMEOUT_MS = 5_000;
const MAX_RESPONSE_BYTES = 64 * 1024;

export interface ListingAnalyticsReaderOptions {
  url: string;
  /** The computer's machine-bound sync credential (MATRIX_SYNC_RUNTIME_TOKEN), handle and slot. */
  machine?: { token: string; handle: string; runtimeSlot?: string };
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** Reads one publisher listing's analytics; `days` is the window (the platform's default is 30). */
export type ListingAnalyticsReader = (listingId: string, days?: number, signal?: AbortSignal) => Promise<StoreListingAnalytics>;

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
 * The platform's listing analytics (R-PS-3) for this computer's owner, over the machine route.
 * Only the path built here is fetched, with a 5 s timeout, redirects refused and at most 64 KB
 * read. The answer is validated; anything else is `unavailable`. The platform's own refusals keep
 * their meaning: `not_found` (not this owner's listing), `forbidden`, `invalid_request`, `busy`.
 */
export function createListingAnalyticsReader(options: ListingAnalyticsReaderOptions): ListingAnalyticsReader {
  const base = new URL(options.url);
  if (!["https:", "http:"].includes(base.protocol) || base.username || base.password) throw new StoreError("unavailable");
  const doFetch = options.fetchImpl ?? fetch;
  return async (listingId, days, callerSignal) => {
    const machine = options.machine;
    if (!machine) throw new StoreError("unavailable");
    const target = new URL(`/internal/containers/${encodeURIComponent(machine.handle)}/store/publisher/listings/${encodeURIComponent(listingId)}/analytics`, base);
    if (machine.runtimeSlot) target.searchParams.set("runtimeSlot", machine.runtimeSlot);
    if (days !== undefined) target.searchParams.set("days", String(days));
    const timeout = AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS);
    try {
      const response = await doFetch(target, {
        // The shape header: this reader accepts `timeZone`, which the platform adds only when asked.
        method: "GET", headers: { accept: "application/json", authorization: `Bearer ${machine.token}`, [STORE_SHAPE_HEADER]: STORE_SHAPE },
        signal: callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout, redirect: "error",
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new StoreError(response.status === 404 ? "not_found" : response.status === 403 ? "forbidden" : response.status === 400 ? "invalid_request" : response.status === 429 ? "busy" : "unavailable");
      }
      const parsed = StoreListingAnalyticsSchema.safeParse(await readBounded(response));
      if (!parsed.success) throw new StoreError("unavailable", parsed.error);
      return parsed.data;
    } catch (error) {
      if (error instanceof StoreError) throw error;
      console.warn("[store] Listing analytics request failed", error instanceof Error ? error.name : "UnknownError");
      throw new StoreError("unavailable", error);
    }
  };
}
