import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  matchStoreListing,
  storeFilterMatchFields,
  storeSearchTerms,
  type StoreSearchPage,
  type StoreSearchQuery,
  firstPartyListingFromGalleryApp,
  isFirstPartyListingId,
  StoreError,
  type StoreCatalogPage,
  type StoreCatalogQuery,
  type StoreHome,
  type StoreHomeSection,
  type StoreListing,
  type StoreListingView,
} from "@matrix-os/contracts/store";
import type { AppGalleryService } from "../app-gallery/service.js";
import { StoreCatalogCache } from "./catalog-cache.js";
import { storeIncompatibility } from "./compatibility.js";
import { isGalleryInstall } from "./gallery-provenance.js";
import { listCommunityInstalls } from "./community-installs.js";
import type { InstallableListing, StorePlatformClient } from "./platform-client.js";

/** Offset cursor for the bundled catalog when no platform is configured (`local.<offset>`). */
function decodeLocalCursor(value: string | undefined): number {
  if (!value) return 0;
  const match = /^local\.(\d{1,4})$/.exec(value);
  if (!match) throw new StoreError("invalid_request");
  return Number(match[1]);
}

interface SearchCursor { o: number; r: string | null; s: number; d: boolean }

const searchCursorKey = randomBytes(32);

function signSearchCursor(scope: string, payload: string): Buffer {
  return createHmac("sha256", searchCursorKey).update(scope).update("\0").update(payload).digest();
}

function encodeSearchCursor(cursor: SearchCursor, scope: string): string {
  const payload = `${cursor.o}.${cursor.s}.${Number(cursor.d)}.${cursor.r ?? ""}`;
  return `${signSearchCursor(scope, payload).toString("base64url")}.${payload}`;
}

function decodeSearchCursor(value: string | undefined, scope: string): SearchCursor {
  if (!value) return { o: 0, r: null, s: 0, d: false };
  const parts = /^([\w-]{43})\.(\d{1,4}\.(?:[0-9]|1[0-9]|2[0-4])\.[01]\.[\w.-]*)$/.exec(value);
  if (!parts) throw new StoreError("invalid_request");
  const tag = Buffer.from(parts[1]!, "base64url");
  const payload = parts[2]!;
  if (tag.toString("base64url") !== parts[1] || !timingSafeEqual(tag, signSearchCursor(scope, payload))) {
    throw new StoreError("invalid_request");
  }
  const [offset, skipped, done, ...remote] = payload.split(".");
  return { o: Number(offset), r: remote.join(".") || null, s: Number(skipped), d: done === "1" };
}

/** Fixed publish date for bundled starters: they ship with the OS, so they are never "new this week". */
export const FIRST_PARTY_PUBLISHED_AT = "2026-12-01T00:00:00.000Z";
const SECTION_MAX = 12;
const NEW_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export interface StoreCatalogService {
  home(): Promise<StoreHome>;
  list(query: StoreCatalogQuery): Promise<Omit<StoreCatalogPage, "items"> & { items: StoreListingView[] }>;
  /** `withPlatformCopy` (detail pages): a bundled app also gets its counts and link from the platform when it answers. */
  listing(id: string, withPlatformCopy?: boolean): Promise<StoreListingView & Pick<InstallableListing, "minMatrixVersion">>;
  search(query: StoreSearchQuery): Promise<StoreSearchPage>;
}

interface CommunityResult { page: StoreCatalogPage | null; failed: boolean }

export function createStoreCatalogService(options: {
  gallery: AppGalleryService;
  platform: StorePlatformClient | null;
  /** When set, Store installs are verified from the local manifests. */
  homePath?: string;
  /** The target computer's Matrix version: home, browse and search listings say when it is too old for a release. */
  computer?: { version: string };
  cache?: StoreCatalogCache<StoreCatalogPage>;
  now?: () => number;
}): StoreCatalogService {
  const now = options.now ?? Date.now;
  const cache = options.cache ?? new StoreCatalogCache<StoreCatalogPage>(200, 60_000, now);

  async function firstParty(): Promise<StoreListingView[]> {
    await refreshCommunity();
    const listings: StoreListingView[] = [];
    for (const app of await options.gallery.list()) {
      const installed = Boolean(app.installed && options.homePath
        && await isGalleryInstall(options.homePath, app.id, app.launchPath));
      listings.push({
        ...firstPartyListingFromGalleryApp(app, FIRST_PARTY_PUBLISHED_AT),
        installed,
        ...(installed ? { launchPath: app.launchPath } : {}),
      });
    }
    return listings;
  }

  /** Fresh cache, then the platform, then stale cache. A platform outage never blanks the Store. */
  async function community(query: StoreCatalogQuery): Promise<CommunityResult> {
    if (!options.platform) return { page: null, failed: false };
    const key = JSON.stringify([query.kind ?? "", query.category ?? "", query.sort ?? "", query.cursor ?? ""]);
    const cached = cache.get(key);
    if (cached?.fresh) return { page: cached.value, failed: false };
    try {
      const page = await options.platform.catalog(query);
      cache.set(key, page);
      return { page, failed: false };
    } catch (error) {
      if (!(error instanceof StoreError)) throw error;
      if (cached) return { page: { ...cached.value, stale: true, asOf: new Date(cached.storedAt).toISOString() }, failed: false };
      return { page: null, failed: true };
    }
  }

  /** Platform copies of first-party listings carry counts; local install state always wins. */
  let installedCommunity = new Map<string, string>();
  async function refreshCommunity(): Promise<void> {
    if (!options.homePath) return;
    installedCommunity = new Map((await listCommunityInstalls(options.homePath)).map(i => [i.listingId, i.path]));
  }
  function view(listing: StoreListing, local: Map<string, StoreListingView>): StoreListingView {
    const mine = local.get(listing.id);
    // The release date is the platform's too, but only when it is about the release this
    // computer bundles: the date of any other release would be shown against the wrong version.
    if (mine) return {
      ...mine, rating: listing.rating, installCount: listing.installCount,
      ...(listing.permalink ? { permalink: listing.permalink } : {}),
      ...(listing.releasedAt && listing.version === mine.version ? { releasedAt: listing.releasedAt } : {}),
    };
    const { minMatrixVersion, ...shown } = listing;
    const path = installedCommunity.get(listing.id);
    if (path) return { ...shown, installed: true, launchPath: path };
    // R-ER-4, from the same rule as detail and install: no Get for a release this computer cannot run.
    const incompatible = options.computer ? storeIncompatibility(options.computer, minMatrixVersion) : null;
    return { ...shown, installed: false, ...(incompatible ? { incompatible } : {}) };
  }

  function section(items: StoreListingView[] | null): StoreHomeSection {
    return items === null ? { status: "error" } : { status: "ok", items: items.slice(0, SECTION_MAX) };
  }

  return {
    async home() {
      const local = await firstParty();
      const byId = new Map(local.map(l => [l.id, l]));
      const [top, fresh] = await Promise.all([community({ kind: "app", sort: "top" }), community({ kind: "app", sort: "new" })]);
      const topItems = top.failed ? null : top.page
        ? top.page.items.map(l => view(l, byId))
        : [...local].sort((a, b) => b.installCount - a.installCount);
      const cutoff = now() - NEW_WINDOW_MS;
      const newItems = fresh.failed ? null : fresh.page
        ? fresh.page.items.filter(l => Date.parse(l.publishedAt) >= cutoff).map(l => view(l, byId))
        : [];
      const madeByMatrix = local.map(l => byId.get(l.id) ?? l);
      const pool = new Map<string, StoreListingView>();
      for (const item of [...(topItems ?? []), ...(newItems ?? []), ...madeByMatrix]) if (!pool.has(item.id)) pool.set(item.id, item);
      const candidates = [...pool.values()].filter(l => l.worksWith.length > 0).slice(0, 64);
      const featured = (topItems ?? madeByMatrix).find(l => l.worksWith.length > 0 && !l.installed) ?? (topItems ?? madeByMatrix)[0] ?? null;
      const pages = [top.page, fresh.page].filter((p): p is StoreCatalogPage => p !== null);
      const stale = pages.some(p => p.stale) || top.failed || fresh.failed;
      const asOf = pages.length ? pages.map(p => p.asOf).sort()[0]! : new Date(now()).toISOString();
      return {
        featured,
        sections: {
          topApps: section(topItems),
          newThisWeek: newItems !== null && newItems.length === 0 ? { status: "hidden" } : section(newItems),
          madeByMatrix: section(madeByMatrix),
        },
        forYouCandidates: candidates,
        asOf,
        stale,
      };
    },

    async list(query) {
      const local = await firstParty();
      const byId = new Map(local.map(l => [l.id, l]));
      const result = await community(query);
      if (result.failed) throw new StoreError("unavailable");
      if (!result.page) {
        // No platform configured: the bundled starters are the whole catalog, paged 24 at a time.
        const items = local.filter(l => (!query.kind || l.kind === query.kind) && (!query.category || l.category === query.category));
        const offset = decodeLocalCursor(query.cursor);
        const more = offset + 24 < items.length;
        return { items: items.slice(offset, offset + 24), nextCursor: more ? `local.${offset + 24}` : null, asOf: new Date(now()).toISOString(), stale: false };
      }
      return { ...result.page, items: result.page.items.map(l => view(l, byId)) };
    },

    /**
     * Search pages never drop results: a gateway cursor walks the bundled starters first, then the
     * platform's pages, remembering how many items of the current platform page were already shown.
     */
    async search(query) {
      const terms = storeSearchTerms(query.q);
      // No terms: a filter-only search (the Works with and Category chips). Everything inside the
      // filters matches, most installed first; with no filter either there is nothing to search.
      const filterMatched = storeFilterMatchFields(query);
      const filterOnly = terms.length === 0;
      if (filterOnly && filterMatched.length === 0) throw new StoreError("invalid_request");
      const mode = filterOnly ? "all" : query.match ?? "all";
      const remoteQuery = { ...query, q: terms.join(" "), match: mode, worksWith: query.worksWith?.toSorted() };
      const scope = JSON.stringify([remoteQuery.q, mode, query.category, remoteQuery.worksWith ?? [], query.orgOnly ?? "0"]);
      const cursor = decodeSearchCursor(query.cursor, scope);
      const local = await firstParty();
      const byId = new Map(local.map(l => [l.id, l]));
      const passesFilters = (l: StoreListingView) => (!query.category || l.category === query.category)
        && (!query.worksWith?.length || query.worksWith.every(id => l.worksWith.some(s => s.id === id)));
      const localHits = local.filter(passesFilters)
        .map(listing => ({ listing, match: filterOnly ? { matched: filterMatched, score: 0 } : matchStoreListing(listing, terms, mode) }))
        .filter((h): h is { listing: StoreListingView; match: NonNullable<typeof h.match> } => h.match !== null)
        .sort((a, b) => b.match.score - a.match.score || b.listing.installCount - a.listing.installCount)
        .map(h => ({ listing: h.listing, matched: h.match.matched }));
      const items: StoreSearchPage["items"] = localHits.slice(cursor.o, cursor.o + 24);
      const localOffset = cursor.o + items.length;
      let remote = cursor.r;
      let skip = cursor.s;
      let remoteDone = cursor.d || !options.platform?.search;
      let stale = false;
      let asOf = new Date(now()).toISOString();
      for (let fetches = 0; items.length < 24 && !remoteDone && fetches < 3; fetches += 1) {
        let page: StoreSearchPage;
        try { page = await options.platform!.search!({ ...remoteQuery, ...(remote ? { cursor: remote } : { cursor: undefined }) }); }
        catch (error) { if (!(error instanceof StoreError)) throw error; stale = true; break; }
        asOf = page.asOf;
        const rest = page.items.slice(skip);
        const need = 24 - items.length;
        for (const item of rest.slice(0, need)) if (!byId.has(item.listing.id)) items.push({ listing: view(item.listing, byId), matched: item.matched });
        if (rest.length > need) { skip += need; break; }
        remote = page.nextCursor;
        skip = 0;
        if (!remote) remoteDone = true;
      }
      const more = localOffset < localHits.length || !remoteDone;
      return {
        items: items.slice(0, 24),
        // A first page the platform did not answer is retried as a whole search. A later page keeps
        // its place: the cursor resumes at the platform page that failed, so "Show more" can retry.
        nextCursor: more && (!stale || query.cursor !== undefined) ? encodeSearchCursor({ o: localOffset, r: remote, s: skip, d: remoteDone }, scope) : null,
        asOf, stale, match: mode,
        // The platform failed part-way: these are the matches found so far, not a finished search.
        ...(stale ? { incomplete: true } : {}),
      };
    },

    async listing(id, withPlatformCopy = false) {
      if (isFirstPartyListingId(id)) {
        const mine = (await firstParty()).find(l => l.id === id);
        if (!mine) throw new StoreError("not_found");
        if (!withPlatformCopy || !options.platform) return mine;
        // A bundled app opens without the platform; only its counts and its link come from there.
        try {
          const copy = await options.platform.listing(id);
          return copy ? view(copy, new Map([[mine.id, mine]])) : mine;
        } catch (error) {
          if (!(error instanceof StoreError)) throw error;
          return mine;
        }
      }
      if (!options.platform) throw new StoreError("not_found");
      await refreshCommunity();
      const listing = await options.platform.listing(id);
      if (!listing) throw new StoreError("not_found");
      const path = installedCommunity.get(listing.id);
      return path ? { ...listing, installed: true, launchPath: path } : { ...listing, installed: false };
    },
  };
}
