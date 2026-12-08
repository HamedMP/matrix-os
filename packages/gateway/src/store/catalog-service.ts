import {
  matchStoreListing,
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
import { listCommunityInstalls } from "./community-installs.js";
import type { StorePlatformClient } from "./platform-client.js";

/** Fixed publish date for bundled starters: they ship with the OS, so they are never "new this week". */
export const FIRST_PARTY_PUBLISHED_AT = "2026-12-01T00:00:00.000Z";
const SECTION_MAX = 12;
const NEW_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export interface StoreCatalogService {
  home(): Promise<StoreHome>;
  list(query: StoreCatalogQuery): Promise<Omit<StoreCatalogPage, "items"> & { items: StoreListingView[] }>;
  listing(id: string): Promise<StoreListingView>;
  search(query: StoreSearchQuery): Promise<StoreSearchPage>;
}

interface CommunityResult { page: StoreCatalogPage | null; failed: boolean }

export function createStoreCatalogService(options: {
  gallery: AppGalleryService;
  platform: StorePlatformClient | null;
  /** When set, community installs are read from manifests so Get becomes Open. */
  homePath?: string;
  cache?: StoreCatalogCache<StoreCatalogPage>;
  now?: () => number;
}): StoreCatalogService {
  const now = options.now ?? Date.now;
  const cache = options.cache ?? new StoreCatalogCache<StoreCatalogPage>(200, 60_000, now);

  async function firstParty(): Promise<StoreListingView[]> {
    await refreshCommunity();
    const apps = await options.gallery.list();
    return apps.map(app => ({
      ...firstPartyListingFromGalleryApp(app, FIRST_PARTY_PUBLISHED_AT),
      installed: app.installed,
      ...(app.installed && app.launchPath ? { launchPath: app.launchPath } : {}),
    }));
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
    if (mine) return { ...mine, rating: listing.rating, installCount: listing.installCount };
    const path = installedCommunity.get(listing.id);
    return path ? { ...listing, installed: true, launchPath: path } : { ...listing, installed: false };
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
        // No platform configured: the bundled starters are the whole catalog.
        const items = local.filter(l => (!query.kind || l.kind === query.kind) && (!query.category || l.category === query.category));
        return { items: query.cursor ? [] : items.slice(0, 24), nextCursor: null, asOf: new Date(now()).toISOString(), stale: false };
      }
      return { ...result.page, items: result.page.items.map(l => view(l, byId)) };
    },

    async search(query) {
      const mode = query.match ?? "all";
      const terms = storeSearchTerms(query.q);
      if (terms.length === 0) throw new StoreError("invalid_request");
      const local = await firstParty();
      const byId = new Map(local.map(l => [l.id, l]));
      const passesFilters = (l: StoreListingView) => (!query.category || l.category === query.category)
        && (!query.worksWith?.length || query.worksWith.every(id => l.worksWith.some(s => s.id === id)));
      // Only bundled starters are searched locally; community listings come from the platform search (S-A2 platform).
      let remote: StoreSearchPage | null = null;
      let failed = false;
      if (options.platform?.search) {
        try { remote = await options.platform.search(query); }
        catch (error) { if (!(error instanceof StoreError)) throw error; failed = true; }
      }
      const seen = new Set<string>();
      const hits: { listing: StoreListingView; matched: StoreSearchPage["items"][number]["matched"]; score: number }[] = [];
      if (!query.cursor) {
        for (const listing of local) {
          if (!passesFilters(listing)) continue;
          const match = matchStoreListing(listing, terms, mode);
          if (match) { hits.push({ listing, ...match }); seen.add(listing.id); }
        }
      }
      for (const item of remote?.items ?? []) {
        if (seen.has(item.listing.id)) continue;
        seen.add(item.listing.id);
        hits.push({ listing: view(item.listing, byId), matched: item.matched, score: 0 });
      }
      hits.sort((a, b) => b.score - a.score || b.listing.installCount - a.listing.installCount);
      return {
        items: hits.slice(0, 24).map(({ listing, matched }) => ({ listing, matched })),
        nextCursor: remote?.nextCursor ?? null,
        asOf: remote?.asOf ?? new Date(now()).toISOString(),
        stale: failed || (remote?.stale ?? false),
        match: mode,
      };
    },

    async listing(id) {
      if (isFirstPartyListingId(id)) {
        const mine = (await firstParty()).find(l => l.id === id);
        if (!mine) throw new StoreError("not_found");
        return mine;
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
