import {
  STORE_CATEGORIES,
  storeCategoryLabel,
  storeErrorCopy,
  type StoreCategoryId,
  type StoreConnection,
  type StoreListingView,
  type StoreMatchField,
  type StoreSearchPage,
} from "@matrix-os/contracts/store";
import { appGalleryBuildPrompt as appGalleryBuildPromptForStore } from "@matrix-os/contracts/app-gallery";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import { StoreAppIcon, StoreGetButton, StoreMeta, StoreShowMore } from "./StoreParts.js";
import { useMorePages } from "./use-more-pages.js";
import { useDelayedTrue } from "./use-store-data.js";
import { orderResults, type SearchState, type StoreSearchFilters } from "./use-store-search.js";
import { Button } from "../Button.js";

const MATCH_LABEL: Record<StoreMatchField, string> = { name: "name", tagline: "tagline", description: "description", category: "category", integrations: "works with" };

export function StoreResultRow({ listing, matched, iconUrl, onSelect, onGet, onOpen }: {
  listing: StoreListingView; matched: readonly StoreMatchField[]; iconUrl: string;
  onSelect(l: StoreListingView): void; onGet(l: StoreListingView): void; onOpen(l: StoreListingView): void;
}) {
  return (
    <li className="mxst-row mxst-result">
      <button type="button" className="mxst-row__main" aria-label={`${listing.name} details`} onClick={() => onSelect(listing)}>
        <StoreAppIcon src={iconUrl} name={listing.name} size={44} />
        <span className="mxst-row__text">
          <strong>{listing.name}</strong>
          <span className="mxst-row__tagline">{listing.tagline}</span>
          <span className="mxst-meta">{listing.creator.name}{listing.worksWith.length ? ` · works with ${listing.worksWith.map(s => s.name).join(", ")}` : ""}</span>
          {matched.length > 0 ? <span className="mxst-matched">Matched in {matched.map(m => MATCH_LABEL[m]).join(", ")}</span> : null}
        </span>
        <StoreMeta listing={listing} />
      </button>
      <StoreGetButton listing={listing} onGet={onGet} onOpen={onOpen} />
    </li>
  );
}

type SearchPageFetcher = (cursor: string, signal: AbortSignal) => Promise<StoreSearchPage>;
const NO_MORE: SearchPageFetcher = () => Promise.resolve({ items: [], nextCursor: null, asOf: new Date(0).toISOString(), stale: false, match: "all" });

export function StoreSearchPageView({ q, state, retry, filters, setFilters, inventory, iconUrl, onBuild, actions, fetchMore = NO_MORE }: {
  q: string; state: SearchState; retry(): void; filters: StoreSearchFilters; setFilters(f: StoreSearchFilters): void; fetchMore?: SearchPageFetcher;
  inventory: readonly StoreConnection[] | null | undefined; iconUrl(l: StoreListingView): string; onBuild(prompt: string): void;
  actions: { onSelect(l: StoreListingView): void; onGet(l: StoreListingView): void; onOpen(l: StoreListingView): void };
}) {
  const skeleton = useDelayedTrue(state.status === "loading");
  const selected = new Set(filters.worksWith);
  // Every active filter stays visible (and removable), then other connections up to eight chips.
  const connected = [...new Set([...filters.worksWith, ...(inventory ?? []).filter(c => c.status === "active").map(c => c.service)])]
    .slice(0, Math.max(8, filters.worksWith.length));
  const toggleService = (id: string) => setFilters({ ...filters, worksWith: selected.has(id) ? filters.worksWith.filter(s => s !== id) : [...filters.worksWith, id] });
  const prompt = appGalleryBuildPromptForStore(q);
  const filtersOn = filters.category !== null || filters.worksWith.length > 0 || filters.readyFirst;
  return (
    <section aria-labelledby="mxst-search-title" className="mxst-search">
      <div className="mxst-filters" role="group" aria-label="Filters">
        <Select value={filters.category ?? "all"} onValueChange={next => setFilters({ ...filters, category: next === "all" ? null : next as StoreCategoryId })}>
          <SelectTrigger size="sm" aria-label="Category"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All categories</SelectItem>
            {STORE_CATEGORIES.map(c => <SelectItem key={c.id} value={c.id}>{c.label}</SelectItem>)}
          </SelectContent>
        </Select>
        {connected.map(service => (
          <button key={service} type="button" className="mxst-filter-chip" aria-pressed={selected.has(service)} onClick={() => toggleService(service)}>Works with {service}</button>
        ))}
        <button type="button" className="mxst-filter-chip" aria-pressed={filters.readyFirst} disabled={!inventory} onClick={() => setFilters({ ...filters, readyFirst: !filters.readyFirst })}>Ready to use first</button>
      </div>
      <SearchBody q={q} state={state} retry={retry} filters={filters} inventory={inventory}
        onClearFilters={filtersOn ? () => setFilters({ category: null, worksWith: [], readyFirst: false }) : undefined} iconUrl={iconUrl} onBuild={onBuild} actions={actions} prompt={prompt} skeleton={skeleton} fetchMore={fetchMore} />
    </section>
  );
}

function SearchBody({ q, state, retry, filters, onClearFilters, inventory, iconUrl, onBuild, actions, prompt, skeleton, fetchMore }: {
  q: string; state: SearchState; retry(): void; filters: StoreSearchFilters; onClearFilters?(): void; inventory: readonly StoreConnection[] | null | undefined; fetchMore: SearchPageFetcher;
  iconUrl(l: StoreListingView): string; onBuild(prompt: string): void; prompt: string | null; skeleton: boolean;
  actions: { onSelect(l: StoreListingView): void; onGet(l: StoreListingView): void; onOpen(l: StoreListingView): void };
}) {
  if (state.status === "loading") return skeleton ? <div className="mxst-skeleton" aria-label="Searching"><div className="mxst-skeleton__row" /><div className="mxst-skeleton__row" /></div> : <div className="mxst-pending" />;
  if (state.status === "error") return <div className="mxst-error" role="alert"><p>{storeErrorCopy(state.code)}</p><Button variant="secondary" size="sm" onClick={retry}>Try again</Button></div>;
  if (state.page.items.length === 0) {
    // Figma 79.26: clear filters (when any are on) or build it.
    return (
      <div className="mxst-empty-state" role="status">
        <h2 id="mxst-search-title" className="mxst-page-title">No apps for “{q}”</h2>
        <p className="mxst-muted">Try fewer words, clear filters, or build it.</p>
        <div className="mxst-dialog__actions">
          {onClearFilters ? <Button variant="secondary" size="sm" onClick={onClearFilters}>Clear filters</Button> : null}
          <Button variant="primary" size="sm" disabled={!prompt} onClick={() => { if (prompt) onBuild(prompt); }}>Build it with Matrix</Button>
        </div>
      </div>
    );
  }
  return <SearchResults q={q} page={state.page} filters={filters} inventory={inventory} iconUrl={iconUrl} onBuild={onBuild} actions={actions} prompt={prompt} fetchMore={fetchMore} />;
}

function SearchResults({ q, page, filters, inventory, iconUrl, onBuild, actions, prompt, fetchMore }: {
  q: string; page: StoreSearchPage; filters: StoreSearchFilters; inventory: readonly StoreConnection[] | null | undefined; fetchMore: SearchPageFetcher;
  iconUrl(l: StoreListingView): string; onBuild(prompt: string): void; prompt: string | null;
  actions: { onSelect(l: StoreListingView): void; onGet(l: StoreListingView): void; onOpen(l: StoreListingView): void };
}) {
  const more = useMorePages(page, fetchMore);
  const count = more.items.length;
  const state = { page: { ...page, items: more.items, nextCursor: more.hasMore ? "more" : null } };
  return (
    <>
      <h2 id="mxst-search-title" className="mxst-page-title">
        {state.page.match === "any" ? <>No exact matches for “{q}” · Close matches</>
          : <>{count}{state.page.nextCursor ? "+" : ""} app{count === 1 ? "" : "s"} for “{q}” · sorted by {filters.readyFirst ? "ready to use first" : "best match"}</>}
        {filters.category ? <span className="mxst-muted"> · {storeCategoryLabel(filters.category)}</span> : null}
      </h2>
      <ul className="mxst-rows">
        {orderResults(state.page.items, filters.readyFirst, inventory).map(({ listing, matched }) => (
          <StoreResultRow key={listing.id} listing={listing} matched={matched} iconUrl={iconUrl(listing)} {...actions} />
        ))}
      </ul>
      <StoreShowMore more={more} />
      {state.page.match === "any" && prompt ? (
        <p className="mxst-build-hint">Not quite it? <Button variant="ghost" size="sm" onClick={() => onBuild(prompt)}>Build it with Matrix</Button></p>
      ) : null}
    </>
  );
}
