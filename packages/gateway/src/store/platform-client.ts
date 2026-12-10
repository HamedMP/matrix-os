import { randomUUID } from "node:crypto";
import { createStoreStateFile } from "./staging.js";
import { z } from "zod/v4";
import { STORE_ARTIFACT_HTTP_MAX_BYTES, StoreCatalogPageSchema, StoreError, StoreListingDetailSchema, StoreListingIdSchema, StoreSearchPageSchema, StoreReviewPageSchema, StorePublisherListingSchema, StoreSignedArtifactSchema, StoreOrgStoreSchema, StoreOrgMembershipSchema, StoreOrgGateAnswerSchema, type StoreOrgGateAnswer, StoreSwitchesSchema, type StoreSwitchesAnswer, type StoreOrgStore, type StoreOrgAction, StoreKeyringSchema, type StoreSignedArtifact, type StorePublisherListing, type StoreSubmission, StoreRatingSummarySchema, type StoreReviewPage, type StoreRatingSet, type StoreCatalogPage, type StoreCatalogQuery, type StoreSearchPage, type StoreSearchQuery, StoreKillListSchema, type StoreKillList, type StoreListingDetail, StoreListingLookupSchema, type StoreListingRelease, StoreInstallSourceSchema, type StoreInstallSource, STORE_SHAPE_HEADER, STORE_SHAPE_CURRENT as STORE_SHAPE } from "@matrix-os/contracts/store";

export const STORE_PLATFORM_TIMEOUT_MS = 5_000;
/**
 * Sent with every Store request to the platform (contracts store/shape.ts): the response shape this gateway reads. The
 * platform adds a field to an answer only for a gateway that says it reads it, because gateways
 * already deployed validate answers strictly and would reject the addition (a platform-first
 * rollout must not break them). Shape 2 adds `releasedAt` on listings and `timeZone` on listing
 * analytics; both stay optional for this gateway, so an older platform's answer is read too.
 */
export { STORE_SHAPE_HEADER, STORE_SHAPE_CURRENT as STORE_SHAPE } from "@matrix-os/contracts/store";
const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_ARTIFACT_RESPONSE_BYTES = STORE_ARTIFACT_HTTP_MAX_BYTES;

export type InstallableListing = StoreListingDetail;

export interface StorePlatformClient {
  catalog(query: StoreCatalogQuery): Promise<StoreCatalogPage>;
  listing(id: string, signal?: AbortSignal): Promise<InstallableListing | null>;
  search?(query: StoreSearchQuery): Promise<StoreSearchPage>;
  reviews?(id: string, cursor?: string): Promise<StoreReviewPage>;
  /** Machine-bound calls: need the computer's runtime credential; absent credentials are `unavailable`. */
  setRating?(id: string, body: StoreRatingSet): Promise<{ average: number; count: number }>;
  recordInstall?(listingId: string, source: StoreInstallSource): Promise<void>;
  /** The app was uninstalled from this computer: its owner stops being eligible to rate it. */
  recordUninstall?(listingId: string): Promise<void>;
  submit?(submission: StoreSubmission): Promise<{ listingId: string; versionId: string; version: string; reviewRequired: boolean }>;
  publisherListings?(): Promise<StorePublisherListing[]>;
  artifact?(listingId: string, signal?: AbortSignal): Promise<StoreSignedArtifact>;
  /**
   * The live releases of up to 50 listings in one machine-bound request (update checks). A listing
   * that is not live and public has no entry in the answer.
   */
  lookup?(listingIds: readonly string[], signal?: AbortSignal): Promise<StoreListingRelease[]>;
  keys?(): Promise<{ id: string; publicKeyPem: string }[]>;
  /** The signed kill list (public); the gateway verifies it before trusting it. */
  killList?(): Promise<StoreKillList>;
  /** The install and publish runtime switches for this computer's owner, as the platform resolves them from PostHog. */
  storeSwitches?(): Promise<StoreSwitchesAnswer>;
  orgs?(): Promise<{ id: string; name: string; role: "admin" | "member" }[]>;
  orgStore?(orgId: string): Promise<StoreOrgStore>;
  /**
   * The org's answer for one release of a listing: the one `versionId` names, or else the live one.
   * `scopesDigest` names the scope set the computer is about to grant from its own copy of that
   * release (a bundled starter): the platform refuses (`conflict`) when its release declares another.
   */
  orgGate?(orgId: string, listingId: string, versionId?: string, scopesDigest?: string): Promise<StoreOrgGateAnswer>;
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

const PausedSchema = z.strictObject({ error: z.literal("paused") });
const MAX_ERROR_BYTES = 256;

/**
 * Whether a 503 is the platform's `{ "error": "paused" }`. Only that exact, small JSON body counts:
 * a proxy's error page, a body that cannot be read or anything else is an outage (false), so an
 * uncertain result is never taken for a definite refusal. The body is consumed either way.
 */
async function saysPaused(response: Response): Promise<boolean> {
  try { return PausedSchema.safeParse(await readBounded(response, MAX_ERROR_BYTES)).success; }
  catch (error) {
    // Not JSON, too large, no body, or the connection dropped mid-body: not an answer.
    console.warn("[store] platform 503 body not read", error instanceof StoreError ? error.code : error instanceof Error ? error.name : "UnknownError");
    return false;
  }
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

  async function get(path: string, params: Record<string, string | undefined>, missingIsNull: boolean, init?: { method: "PUT" | "POST" | "GET" | "DELETE"; body?: unknown; timeoutMs?: number; maxBytes?: number }, callerSignal?: AbortSignal): Promise<unknown | null> {
    const target = new URL(path, base);
    for (const [key, value] of Object.entries(params)) if (value !== undefined) target.searchParams.set(key, value);
    try {
      const headers: Record<string, string> = { accept: "application/json", [STORE_SHAPE_HEADER]: STORE_SHAPE };
      if (init) {
        if (!options.machine) throw new StoreError("unavailable");
        headers.authorization = `Bearer ${options.machine.token}`;
        headers["content-type"] = "application/json";
      }
      const timeout = AbortSignal.timeout(init?.timeoutMs ?? timeoutMs);
      const signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
      const response = await doFetch(target, { method: init?.method ?? "GET", headers, ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}), signal, redirect: "error" });
      if (response.status === 409 && init) { await response.body?.cancel(); throw new StoreError("conflict"); }
      if (response.status === 403 && init) { await response.body?.cancel(); throw new StoreError("forbidden"); }
      if (response.status === 404 && missingIsNull) { await response.body?.cancel(); return null; }
      // Another 4xx on a write is a definite answer (not accepted), unlike a 5xx or a lost reply.
      if (response.status >= 400 && response.status < 500 && init?.method && init.method !== "GET") { await response.body?.cancel(); throw new StoreError(response.status === 429 ? "busy" : response.status === 413 ? "too_large" : "invalid_request"); }
      // A pause is the platform's answer (the Store or this switch is off for this owner), refused
      // before it read anything: a definite "no", unlike any other 5xx or a lost reply.
      if (response.status === 503 && await saysPaused(response)) throw new StoreError("paused");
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
      // A filter-only search has no text to send.
      const body = await get("/api/store/v2/search", { q: query.q || undefined, category: query.category, worksWith: query.worksWith?.join(","), match: query.match, cursor: query.cursor }, false);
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
    async artifact(listingId, signal) {
      const machine = options.machine;
      if (!machine) throw new StoreError("unavailable");
      const body = await get(`/internal/containers/${encodeURIComponent(machine.handle)}/store/listings/${encodeURIComponent(listingId)}/artifact`, { runtimeSlot: machine.runtimeSlot }, false, { method: "GET", timeoutMs: 30_000, maxBytes: MAX_ARTIFACT_RESPONSE_BYTES }, signal);
      const parsed = StoreSignedArtifactSchema.safeParse(body);
      if (!parsed.success) throw new StoreError("unavailable", parsed.error);
      return parsed.data;
    },
    async lookup(listingIds, signal) {
      const machine = options.machine;
      if (!machine) throw new StoreError("unavailable");
      const body = await get(`/internal/containers/${encodeURIComponent(machine.handle)}/store/listings/lookup`, { runtimeSlot: machine.runtimeSlot }, false, { method: "POST", body: { type: "lookup", ids: listingIds } }, signal);
      const parsed = StoreListingLookupSchema.safeParse(body);
      if (!parsed.success) throw new StoreError("unavailable", parsed.error);
      return parsed.data.items;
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
    async storeSwitches() {
      const machine = options.machine;
      if (!machine) throw new StoreError("unavailable");
      const body = await get(`/internal/containers/${encodeURIComponent(machine.handle)}/store/switches`, { runtimeSlot: machine.runtimeSlot }, false, { method: "GET" });
      const parsed = StoreSwitchesSchema.safeParse(body);
      if (!parsed.success) throw new StoreError("unavailable", parsed.error);
      return parsed.data;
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
    async orgGate(orgId, listingId, versionId, scopesDigest) {
      const machine = options.machine;
      if (!machine) throw new StoreError("unavailable");
      const body = await get(`/internal/containers/${encodeURIComponent(machine.handle)}/store/orgs/${encodeURIComponent(orgId)}/store/gate`, { runtimeSlot: machine.runtimeSlot, listingId, versionId, scopesDigest }, false, { method: "GET" });
      // An answer that does not say which release it judged is no answer (fail closed).
      const parsed = StoreOrgGateAnswerSchema.safeParse(body);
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
    async listing(id, signal) {
      const body = await get(`/api/store/v2/listings/${encodeURIComponent(id)}`, {}, true, undefined, signal);
      if (body === null) return null;
      const parsed = StoreListingDetailSchema.safeParse(body);
      if (!parsed.success) throw new StoreError("unavailable", parsed.error);
      return parsed.data;
    },
  };
}

const MAX_PENDING_REPORTS = 512;
const REPORT_RETRY_MS = 1000;
const ReportSchema = z.strictObject({
  id: z.uuid(),
  listingId: StoreListingIdSchema,
  installed: z.boolean(),
  /** For an install: the Store entry point it was started from. Absent (older reports, an Undo): `other`. */
  source: StoreInstallSourceSchema.optional(),
  attempts: z.number().int().min(0).max(10),
  nextAt: z.number().int().nonnegative(),
});
type InstallReport = z.infer<typeof ReportSchema>;

/** At-least-once delivery. A failed report only delays later reports for that same listing. */
export function createStoreInstallReports(homePath: string, platform: StorePlatformClient) {
  const file = createStoreStateFile(homePath, null, "reports.json", z.array(ReportSchema).max(MAX_PENDING_REPORTS), 128 * 1024);
  let entries: InstallReport[] | undefined;
  let writes = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active = false;
  let closed = false;

  function change(update: (current: InstallReport[]) => InstallReport[]): Promise<void> {
    const write = writes.then(async () => {
      entries ??= await file.read() ?? [];
      const next = update(entries);
      await file.write(next);
      entries = next;
    });
    writes = write.catch((error: unknown) => {
      console.warn("[store] install reports could not be saved", error instanceof Error ? error.name : "UnknownError");
    });
    return write;
  }

  function schedule(delay = 0): void {
    if (closed || active) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      active = true;
      void deliver().then(
        next => { active = false; if (next !== undefined) schedule(next); },
        (error: unknown) => {
          console.warn("[store] install report queue unavailable", error instanceof Error ? error.name : "UnknownError");
          active = false;
          schedule(REPORT_RETRY_MS);
        },
      );
    }, delay);
    timer.unref();
  }

  async function deliver(): Promise<number | undefined> {
    await writes;
    // Load through the same chain as updates to avoid racing the first enqueue after startup.
    if (!entries) {
      const loading = writes.then(async () => { entries ??= await file.read() ?? []; });
      writes = loading.catch((error: unknown) => console.warn("[store] install reports could not be loaded", error instanceof Error ? error.name : "UnknownError"));
      await loading;
    }
    const now = Date.now();
    const seen = new Set<string>(); // At most MAX_PENDING_REPORTS entries for this delivery.
    let nextAt = Infinity;
    for (const item of entries ?? []) {
      if (closed) return;
      if (seen.has(item.listingId)) continue;
      seen.add(item.listingId);
      nextAt = Math.min(nextAt, item.nextAt);
      if (item.nextAt > now) continue;
      let sent = false;
      try {
        if (item.installed && platform.recordInstall) await platform.recordInstall(item.listingId, item.source ?? "other");
        else if (!item.installed && platform.recordUninstall) await platform.recordUninstall(item.listingId);
        else throw new StoreError("unavailable");
        sent = true;
      } catch (error) {
        console.warn("[store] install report will retry", error instanceof StoreError ? error.code : "UnknownError");
      }
      if (closed) return;
      await change(current => sent
        ? current.filter(report => report.id !== item.id)
        : current.map(report => report.id === item.id ? {
          ...report, attempts: Math.min(item.attempts + 1, 10),
          nextAt: Date.now() + Math.min(REPORT_RETRY_MS * 2 ** item.attempts, 60_000),
        } : report));
      return 0;
    }
    return Number.isFinite(nextAt) ? Math.max(0, nextAt - now) : undefined;
  }

  schedule();
  return {
    /** `source`: for an install, the Store entry point it was started from. */
    async enqueue(listingId: string, installed: boolean, source?: StoreInstallSource): Promise<void> {
      if (closed) throw new StoreError("unavailable");
      await change(current => {
        if (current.length >= MAX_PENDING_REPORTS) throw new StoreError("busy");
        return [...current, { id: randomUUID(), listingId, installed, ...(installed && source ? { source } : {}), attempts: 0, nextAt: Date.now() }];
      });
      schedule();
    },
    close(): Promise<void> {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      return writes;
    },
  };
}
