import { Search, Sparkles, X } from "lucide-react";
import {
  STORE_CATEGORIES,
  deriveStoreIntegrationStates,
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
import { StoreAppIcon, StoreGetButton, StoreIntegrationChip, StoreMeta, StoreShowMore } from "./StoreParts.js";
import { useMorePages } from "./use-more-pages.js";
import { useDelayedTrue } from "./use-store-data.js";
import { orderResults, type SearchState, type StoreSearchFilters } from "./use-store-search.js";
import { Button } from "../Button.js";

const MATCH_LABEL: Record<StoreMatchField, string> = { name: "name", tagline: "tagline", description: "description", category: "category", integrations: "works with" };

type Actions = { onSelect(l: StoreListingView): void; onGet(l: StoreListingView): void; onOpen(l: StoreListingView): void };
type Inventory = readonly StoreConnection[] | null | undefined;

/** Figma 79.2 result card: icon, name and creator, description, integration chips; rating and Get on the right. */
export function StoreResultCard({ listing, matched, iconUrl, inventory, onSelect, onGet, onOpen }: Actions & {
  listing: StoreListingView; matched: readonly StoreMatchField[]; iconUrl: string; inventory: Inventory;
}) {
  const states = deriveStoreIntegrationStates(listing.worksWith, inventory ?? null);
  return (
    <li className="mxst-result-card">
      <button type="button" className="mxst-result-card__main" aria-label={`${listing.name} details`} onClick={() => onSelect(listing)}>
        <StoreAppIcon src={iconUrl} name={listing.name} size={44} />
        <span className="mxst-result-card__text">
          <span className="mxst-result-card__title"><strong>{listing.name}</strong><span className="mxst-muted">by {listing.creator.name}</span></span>
          <span className="mxst-row__tagline">{listing.description || listing.tagline}</span>
          {/* Figma shows no match line; the matched fields stay available to screen readers. */}
          {matched.length > 0 ? <span className="mxst-sr-only">Matched in {matched.map(m => MATCH_LABEL[m]).join(", ")}</span> : null}
        </span>
      </button>
      {listing.worksWith.length > 0 ? (
        <span className="mxst-result-card__chips">
          {listing.worksWith.map((service, i) => <StoreIntegrationChip key={service.id} service={service} state={states[i]?.state ?? "unknown"} />)}
        </span>
      ) : null}
      <span className="mxst-result-card__aside">
        <StoreMeta listing={listing} />
        <StoreGetButton listing={listing} onGet={onGet} onOpen={onOpen} />
      </span>
    </li>
  );
}

/** Figma 79.26 Close matches: a compact tile per listing. */
function CloseMatchTile({ listing, iconUrl, onSelect, onGet, onOpen }: Actions & { listing: StoreListingView; iconUrl: string }) {
  return (
    <li className="mxst-close-match">
      <button type="button" className="mxst-close-match__main" aria-label={`${listing.name} details`} onClick={() => onSelect(listing)}>
        <StoreAppIcon src={iconUrl} name={listing.name} size={40} />
        <span className="mxst-row__text">
          <strong>{listing.name}</strong>
          <span className="mxst-row__tagline">{listing.tagline}</span>
          <StoreMeta listing={listing} withCategory />
        </span>
      </button>
      <StoreGetButton listing={listing} onGet={onGet} onOpen={onOpen} />
    </li>
  );
}

/** Every close match the Store returned, continued with Show more like the results list. */
function CloseMatches({ page, iconUrl, actions, fetchMore }: { page: StoreSearchPage; iconUrl(l: StoreListingView): string; actions: Actions; fetchMore: SearchPageFetcher }) {
  const more = useMorePages(page, fetchMore);
  return (
    <section className="mxst-close-matches" aria-labelledby="mxst-close-matches">
      <h3 id="mxst-close-matches" className="mxst-section-title">Close matches</h3>
      <ul className="mxst-close-matches__grid">
        {more.items.map(({ listing }) => <CloseMatchTile key={listing.id} listing={listing} iconUrl={iconUrl(listing)} {...actions} />)}
      </ul>
      <StoreShowMore more={more} />
    </section>
  );
}

type SearchPageFetcher = (cursor: string, signal: AbortSignal) => Promise<StoreSearchPage>;
const NO_MORE: SearchPageFetcher = () => Promise.resolve({ items: [], nextCursor: null, asOf: new Date(0).toISOString(), stale: false, match: "all" });
const NO_NAMES: ReadonlyMap<string, string> = new Map();

/** Service names as listings carry them: the Store's Home, then this page's results, then the id. */
function searchServiceNames(serviceNames: ReadonlyMap<string, string>, state: SearchState): Map<string, string> {
  const names = new Map(serviceNames);
  if (state.status === "ready") for (const { listing } of state.page.items) for (const s of listing.worksWith) if (!names.has(s.id)) names.set(s.id, s.name);
  return names;
}

/** Typed text reads "for “q”"; a filter-only search names its filters (Works with, Category). */
function searchScope(q: string, filters: StoreSearchFilters, names: ReadonlyMap<string, string>): { scope: string; prompt: string | null } {
  const serviceList = filters.worksWith.map(id => names.get(id) ?? id).join(" and ");
  const typed = q.trim();
  const scope = typed ? `for “${typed}”`
    : [serviceList ? `that work with ${serviceList}` : null, filters.category ? `in ${storeCategoryLabel(filters.category)}` : null].filter(Boolean).join(" ");
  return { scope, prompt: appGalleryBuildPromptForStore(typed || (serviceList ? `an app that works with ${serviceList}` : "")) };
}

/** Figma 79.2 filter bar: Category, Works with chips (active ones keep an ×), and Clear filters with results. */
function SearchFilterBar({ filters, setFilters, inventory, names, onClear }: {
  filters: StoreSearchFilters; setFilters(f: StoreSearchFilters): void; inventory: Inventory; names: ReadonlyMap<string, string>; onClear?(): void;
}) {
  const selected = new Set(filters.worksWith);
  // Every active filter stays visible (and removable), then other connections up to eight chips.
  const connected = [...new Set([...filters.worksWith, ...(inventory ?? []).filter(c => c.status === "active").map(c => c.service)])]
    .slice(0, Math.max(8, filters.worksWith.length));
  const toggleService = (id: string) => setFilters({ ...filters, worksWith: selected.has(id) ? filters.worksWith.filter(s => s !== id) : [...filters.worksWith, id] });
  return (
    <div className="mxst-filters" role="group" aria-label="Filters">
      <Select value={filters.category ?? ""} onValueChange={next => setFilters({ ...filters, category: next === "all" ? null : next as StoreCategoryId })}>
        <SelectTrigger size="sm" aria-label="Category"><SelectValue placeholder="Category" /></SelectTrigger>
        <SelectContent>
          <SelectItem value="all">All categories</SelectItem>
          {STORE_CATEGORIES.map(c => <SelectItem key={c.id} value={c.id}>{c.label}</SelectItem>)}
        </SelectContent>
      </Select>
      {connected.map(service => (
        <button key={service} type="button" className="mxst-filter-chip" aria-pressed={selected.has(service)} onClick={() => toggleService(service)}>
          {selected.has(service) ? <X size={12} aria-hidden="true" /> : null}Works with {names.get(service) ?? service}
        </button>
      ))}
      {onClear ? <Button variant="ghost" size="sm" className="mxst-filters__clear" onClick={onClear}>Clear filters</Button> : null}
    </div>
  );
}

export function StoreSearchPageView({ q, state, retry, filters, setFilters, inventory, serviceNames = NO_NAMES, iconUrl, onBuild, actions, fetchMore = NO_MORE }: {
  q: string; state: SearchState; retry(): void; filters: StoreSearchFilters; setFilters(f: StoreSearchFilters): void; fetchMore?: SearchPageFetcher;
  inventory: Inventory; serviceNames?: ReadonlyMap<string, string>; iconUrl(l: StoreListingView): string; onBuild(prompt: string): void; actions: Actions;
}) {
  const skeleton = useDelayedTrue(state.status === "loading");
  const names = searchServiceNames(serviceNames, state);
  const { scope, prompt } = searchScope(q, filters, names);
  const filtersOn = filters.category !== null || filters.worksWith.length > 0 || filters.readyFirst;
  const clearFilters = filtersOn ? () => setFilters({ category: null, worksWith: [], readyFirst: false }) : undefined;
  // The empty state carries its own Clear filters (79.26); the bar's is for a page with results (79.2).
  const hasResults = state.status === "ready" && state.page.items.length > 0 && state.page.match === "all";
  return (
    <section aria-labelledby="mxst-search-title" className="mxst-search">
      <SearchFilterBar filters={filters} setFilters={setFilters} inventory={inventory} names={names} onClear={hasResults ? clearFilters : undefined} />
      <SearchBody q={q} scope={scope} state={state} retry={retry} filters={filters} inventory={inventory} onClearFilters={clearFilters}
        onToggleReady={() => setFilters({ ...filters, readyFirst: !filters.readyFirst })}
        iconUrl={iconUrl} onBuild={onBuild} actions={actions} prompt={prompt} skeleton={skeleton} fetchMore={fetchMore} />
    </section>
  );
}

/** Figma 79.26: centred search icon, the heading, the hint, Clear filters (when any are on) and Build it. */
/** `onBuild` absent: close matches follow, so building is offered after them (BuildHint) instead. */
function NoResults({ scope, onClearFilters, onBuild, prompt }: { scope: string; onClearFilters?(): void; onBuild?(prompt: string): void; prompt: string | null }) {
  return (
    <div className="mxst-no-results" role="status">
      <span className="mxst-no-results__icon" aria-hidden="true"><Search size={16} /></span>
      <h2 id="mxst-search-title" className="mxst-no-results__title">No apps {scope}</h2>
      <p className="mxst-muted">Try fewer words, clear filters, or build it.</p>
      <div className="mxst-dialog__actions">
        {onClearFilters ? <Button variant="secondary" size="sm" onClick={onClearFilters}>Clear filters</Button> : null}
        {onBuild ? <Button variant="primary" size="sm" disabled={!prompt} onClick={() => { if (prompt) onBuild(prompt); }}><Sparkles size={13} aria-hidden="true" />Build it with Matrix</Button> : null}
      </div>
    </div>
  );
}

/** After close matches: building is still one click away, without pitching it above apps that may do the job. */
function BuildHint({ onBuild, prompt }: { onBuild(prompt: string): void; prompt: string | null }) {
  if (!prompt) return null;
  return (
    <p className="mxst-build-hint">Not quite it?{" "}
      <Button variant="ghost" size="sm" onClick={() => onBuild(prompt)}><Sparkles size={13} aria-hidden="true" />Build it with Matrix</Button>
    </p>
  );
}

function SearchBody({ q, scope, state, retry, filters, onClearFilters, onToggleReady, inventory, iconUrl, onBuild, actions, prompt, skeleton, fetchMore }: {
  q: string; scope: string; state: SearchState; retry(): void; filters: StoreSearchFilters; onClearFilters?(): void; onToggleReady(): void; inventory: Inventory; fetchMore: SearchPageFetcher;
  iconUrl(l: StoreListingView): string; onBuild(prompt: string): void; prompt: string | null; skeleton: boolean; actions: Actions;
}) {
  if (state.status === "loading") return skeleton ? <div className="mxst-skeleton" aria-label="Searching"><div className="mxst-skeleton__row" /><div className="mxst-skeleton__row" /></div> : <div className="mxst-pending" />;
  if (state.status === "error") return <div className="mxst-error" role="alert"><p>{storeErrorCopy(state.code)}</p><Button variant="secondary" size="sm" onClick={retry}>Try again</Button></div>;
  if (state.page.items.length === 0 && state.page.incomplete) {
    // The Store did not answer: this is not "no app does this", so nothing is pitched.
    return (
      <div className="mxst-error" role="alert">
        <h2 id="mxst-search-title" className="mxst-page-title">Couldn't finish searching {scope}</h2>
        <p className="mxst-muted">The Matrix Store didn't answer, so this search is incomplete.</p>
        <Button variant="secondary" size="sm" onClick={retry}>Try again</Button>
      </div>
    );
  }
  if (state.page.items.length === 0) return <NoResults scope={scope} onClearFilters={onClearFilters} onBuild={onBuild} prompt={prompt} />;
  if (state.page.match === "any" && !state.page.incomplete) {
    // No listing matched every word: say so, then show the ones that matched some (79.26).
    return (
      <>
        <NoResults scope={scope} onClearFilters={onClearFilters} prompt={prompt} />
        <CloseMatches page={state.page} iconUrl={iconUrl} actions={actions} fetchMore={fetchMore} />
        <BuildHint onBuild={onBuild} prompt={prompt} />
      </>
    );
  }
  return <SearchResults scope={scope} typed={q.trim() !== ""} page={state.page} retry={retry} filters={filters} onToggleReady={onToggleReady} inventory={inventory} iconUrl={iconUrl} actions={actions} fetchMore={fetchMore} />;
}

/** Figma 79.2: bold count and query, then "· sorted by …" small. An unfinished search only counts what it found. */
function SearchHeading({ scope, typed, count, hasMore, incomplete, filters }: { scope: string; typed: boolean; count: number; hasMore: boolean; incomplete: boolean; filters: StoreSearchFilters }) {
  const apps = `${count}${hasMore && !incomplete ? "+" : ""} app${count === 1 ? "" : "s"}`;
  return (
    <h2 id="mxst-search-title" className="mxst-search__title">
      {incomplete ? <>{apps} found so far {scope}</> : <>{apps} {scope}{" "}<span className="mxst-search__sort">· sorted by {filters.readyFirst ? "ready to use first" : "best match"}</span></>}
      {typed && filters.category ? <>{" "}<span className="mxst-search__sort">· {storeCategoryLabel(filters.category)}</span></> : null}
    </h2>
  );
}

function SearchResults({ scope, typed, page, retry, filters, onToggleReady, inventory, iconUrl, actions, fetchMore }: {
  scope: string; typed: boolean; page: StoreSearchPage; retry(): void; filters: StoreSearchFilters; onToggleReady(): void; inventory: Inventory; fetchMore: SearchPageFetcher;
  iconUrl(l: StoreListingView): string; actions: Actions;
}) {
  const more = useMorePages(page, fetchMore);
  const count = more.items.length;
  // An unfinished first page is searched again; an unfinished later page continues from its cursor.
  const incomplete = page.incomplete === true || more.incomplete;
  return (
    <>
      <div className="mxst-search__head">
        <SearchHeading scope={scope} typed={typed} count={count} hasMore={more.hasMore} incomplete={incomplete} filters={filters} />
        <button type="button" className="mxst-search__ready" aria-pressed={filters.readyFirst} disabled={!inventory} onClick={onToggleReady}>Ready to use first</button>
      </div>
      {incomplete ? (
        <div className="mxst-banner" role="alert">
          <p>The Matrix Store didn't answer, so this search is incomplete.</p>
          <Button variant="secondary" size="sm" disabled={more.loading} aria-busy={more.loading || undefined} onClick={page.incomplete ? retry : more.loadMore}>Try again</Button>
        </div>
      ) : null}
      <ul className="mxst-result-cards" aria-label="Results">
        {orderResults(more.items, filters.readyFirst, inventory).map(({ listing, matched }) => (
          <StoreResultCard key={listing.id} listing={listing} matched={matched} iconUrl={iconUrl(listing)} inventory={inventory} {...actions} />
        ))}
      </ul>
      {incomplete ? null : <StoreShowMore more={more} />}
    </>
  );
}
