import { ArrowLeft, ArrowUp, ChevronRight, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  storeCategoryLabel,
  storeErrorCopy,
  type StoreCategoryId,
  type StoreHome,
  type StoreListingView,
} from "@matrix-os/contracts/store";
import { CATEGORY_BLURB, CategoryIcon, StoreDiscover, StoreSectionPage, type StoreHomeSectionKey } from "./StoreDiscover.js";
import { InstallDialog } from "./InstallDialog.js";
import { StoreReviews } from "./StoreReviews.js";
import { MyApps } from "./MyApps.js";
import type { StoreInitialView } from "./store-launch.js";
import { Publishing } from "./Publishing.js";
import { OrgStore } from "./OrgStore.js";
import { StoreSearchPageView } from "./StoreSearch.js";
import { useStoreSearch, type StoreSearchFilters } from "./use-store-search.js";
import { StoreAppTile, StoreShowMore } from "./StoreParts.js";
import { useMorePages } from "./use-more-pages.js";
import { StoreListingDetail } from "./StoreListingDetail.js";
import { StoreToolbarFilters } from "./StoreToolbarFilters.js";
import { storeConnectedServices, storeServiceNames } from "./toolbar-services.js";
import { useBackgroundInstalls } from "./use-background-installs.js";
import { createStoreClient, type StoreClient, type StorePort } from "./store-port.js";
import { useDelayedTrue, useStoreLoad, type Loadable, type StoreInventory } from "./use-store-data.js";
import { StoreButton } from "./StoreParts.js";
import { storeListingIcon } from "./store-format.js";

type Route =
  | { kind: "discover" }
  | { kind: "category"; category: StoreCategoryId | null }
  | { kind: "section"; section: StoreHomeSectionKey }
  | { kind: "search"; q: string; worksWith?: string[] }
  | { kind: "my-apps" }
  | { kind: "publishing" }
  | { kind: "org"; orgId: string }
  | { kind: "listing"; id: string; from: Route };

export interface StoreViewProps {
  port: StorePort;
  /** The view a launch opens (⌘K "My apps", "Publish an app", "Search the Store"). */
  initialView?: StoreInitialView;
}

function Skeleton({ loading }: { loading: boolean }) {
  const show = useDelayedTrue(loading);
  if (!show) return <div className="mxst-pending" aria-busy="true" />;
  return (
    <div className="mxst-skeleton" aria-busy="true" aria-label="Loading the Matrix Store">
      {Array.from({ length: 6 }, (_, i) => <div key={i} className="mxst-skeleton__row" />)}
    </div>
  );
}

function ErrorState({ code, onRetry }: { code: string; onRetry(): void }) {
  return (
    <div className="mxst-error" role="alert">
      <p>{code === "offline" ? "You're offline. Installing needs a connection." : storeErrorCopy(code)}</p>
      <StoreButton variant="secondary" size="sm" onClick={onRetry}>Try again</StoreButton>
    </div>
  );
}

function render<T>(state: Loadable<T>, retry: () => void, ready: (value: T) => React.ReactNode) {
  if (state.status === "loading") return <Skeleton loading />;
  if (state.status === "error") return <ErrorState code={state.code} onRetry={retry} />;
  return ready(state.value);
}

type CatalogViewPage = Awaited<ReturnType<StoreClient["catalog"]>>;

/** A category page, or every app ("All categories") when `category` is null. `refresh` changes after an
 * install, so Get buttons turn into Open without leaving the page. */
function CategoryPage({ client, category, refresh, iconUrl, systemIconUrl, actions }: {
  client: StoreClient; category: StoreCategoryId | null; refresh: number; iconUrl(l: StoreListingView): string; systemIconUrl(slug: string): string;
  actions: { onSelect(l: StoreListingView): void; onGet(l: StoreListingView): void; onOpen(l: StoreListingView): void };
}) {
  const [state, retry] = useStoreLoad(`category:${category ?? "all"}:${refresh}`, signal => client.catalog(category ? { category } : {}, signal));
  const title = category ? storeCategoryLabel(category) : "All apps";
  return (
    <section aria-labelledby="mxst-category-title" className="mxst-category-page">
      {/* Figma 79.3 Category head: art, name, one line. */}
      <header className="mxst-category-head">
        {category ? <CategoryIcon category={category} systemIconUrl={systemIconUrl} size={56} /> : null}
        <div>
          <h2 id="mxst-category-title" className="mxst-page-title">{title}</h2>
          <p className="mxst-category-head__blurb">{category ? CATEGORY_BLURB[category] : "Every app in the Matrix Store."}</p>
        </div>
      </header>
      {render(state, retry, page => page.items.length === 0
        ? <p className="mxst-empty">{category ? `No ${title} apps yet.` : "No apps yet."} Ask Matrix to build one from New app.</p>
        : <CategoryRows client={client} category={category} page={page} iconUrl={iconUrl} actions={actions} />)}
    </section>
  );
}

function CategoryRows({ client, category, page, iconUrl, actions }: {
  client: StoreClient; category: StoreCategoryId | null; page: CatalogViewPage; iconUrl(l: StoreListingView): string;
  actions: { onSelect(l: StoreListingView): void; onGet(l: StoreListingView): void; onOpen(l: StoreListingView): void };
}) {
  const fetchPage = useCallback((cursor: string, signal: AbortSignal) => client.catalog(category ? { category, cursor } : { cursor }, signal), [client, category]);
  const more = useMorePages(page, fetchPage);
  return (
    <>
      <div className="mxst-tiles">
        {more.items.map(listing => <StoreAppTile key={listing.id} listing={listing} iconUrl={iconUrl(listing)} {...actions} />)}
      </div>
      <StoreShowMore more={more} />
    </>
  );
}

/** R-DT-6: copies the public listing URL; the state message is the only feedback. */
function ShareButton({ listing }: { listing: StoreListingView }) {
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");
  const publisher = listing.creator.kind === "matrix" ? "matrix" : listing.creator.handle ?? "apps";
  const url = `https://app.matrix-os.com/store/${encodeURIComponent(publisher)}/${encodeURIComponent(listing.slug)}`;
  return (
    <StoreButton variant="ghost" size="sm" aria-label={`Share ${listing.name}`} onClick={async () => {
      try { await navigator.clipboard.writeText(url); setCopied("copied"); }
      catch (error) { console.warn("[store] copy failed", error instanceof Error ? error.name : "UnknownError"); setCopied("failed"); }
    }}>{copied === "copied" ? "Link copied" : copied === "failed" ? "Couldn't copy" : "Share"}</StoreButton>
  );
}

function ListingPage({ client, id, inventory, iconUrl, actions }: {
  client: StoreClient; id: string; inventory: StoreInventory | undefined; iconUrl(l: StoreListingView): string;
  actions: { onGet(l: StoreListingView): void; onOpen(l: StoreListingView): void };
}) {
  const [state, retry] = useStoreLoad(`listing:${id}`, signal => client.listing(id, signal));
  return render(state, retry, listing => (
    <StoreListingDetail listing={listing} inventory={inventory} iconUrl={iconUrl} onGet={actions.onGet} onOpen={actions.onOpen}
      share={<ShareButton listing={listing} />} reviews={<StoreReviews client={client} listing={listing} />} />
  ));
}

function SearchRoute({ client, q, initialWorksWith, refresh, inventory, iconUrl, onBuild, actions, home }: {
  client: StoreClient; q: string; initialWorksWith?: readonly string[]; refresh: number; inventory: StoreInventory | undefined; iconUrl(l: StoreListingView): string; onBuild(prompt: string): void;
  home: StoreHome | null;
  actions: { onSelect(l: StoreListingView): void; onGet(l: StoreListingView): void; onOpen(l: StoreListingView): void };
}) {
  const [filters, setFilters] = useState<StoreSearchFilters>(() => ({ category: null, worksWith: [...(initialWorksWith ?? [])], readyFirst: false }));
  const [state, retry] = useStoreSearch(client, q, filters, refresh);
  const serviceNames = useMemo(() => storeServiceNames(home), [home]);
  const match = state.status === "ready" ? state.page.match : "all";
  const fetchMore = useCallback((cursor: string, signal: AbortSignal) => client.search({
    q, match, cursor, ...(filters.category ? { category: filters.category } : {}), ...(filters.worksWith.length ? { worksWith: filters.worksWith } : {}),
  }, signal), [client, q, match, filters.category, filters.worksWith]);
  return <StoreSearchPageView q={q} state={state} retry={retry} filters={filters} setFilters={setFilters} inventory={inventory} serviceNames={serviceNames} iconUrl={iconUrl} onBuild={onBuild} actions={actions} fetchMore={fetchMore} />;
}

type Actions = { onSelect(l: StoreListingView): void; onGet(l: StoreListingView): void; onOpen(l: StoreListingView): void };

function RouteBody({ route, setRoute, client, port, home, retryHome, inventory, iconUrl, actions, listingRevision }: {
  route: Route; setRoute(route: Route): void; client: StoreClient; port: StorePort; home: Loadable<StoreHome & { offline?: boolean }>;
  retryHome(): void; inventory: StoreInventory | undefined; iconUrl(l: StoreListingView): string; actions: Actions; listingRevision: number;
}) {
  switch (route.kind) {
    case "discover":
      return render(home, retryHome, value => (
        <StoreDiscover home={value} onRetry={retryHome} inventory={inventory} iconUrl={iconUrl} systemIconUrl={slug => port.iconUrl({ type: "system", slug })} onCategory={category => setRoute({ kind: "category", category })}
          onAllCategories={() => setRoute({ kind: "category", category: null })} onSeeAll={section => setRoute({ kind: "section", section })} {...actions} />
      ));
    case "section":
      return render(home, retryHome, value => <StoreSectionPage home={value} inventory={inventory} section={route.section} iconUrl={iconUrl} {...actions} />);
    case "publishing":
      return <Publishing client={client} />;
    case "org":
      return <OrgStore client={client} orgId={route.orgId} />;
    case "my-apps":
      // An install that finishes while My apps is open shows up (reloaded in place, Undo kept).
      return <MyApps refresh={listingRevision} client={client} port={port} inventory={inventory} onBrowse={() => setRoute({ kind: "discover" })} onChanged={retryHome} />;
    case "search":
      return <SearchRoute key={route.worksWith?.join(",") ?? ""} client={client} q={route.q} initialWorksWith={route.worksWith} refresh={listingRevision} inventory={inventory} iconUrl={iconUrl} onBuild={prompt => port.buildWithMatrix(prompt)} actions={actions}
        home={home.status === "ready" ? home.value : null} />;
    case "category":
      return <CategoryPage client={client} category={route.category} refresh={listingRevision} iconUrl={iconUrl} systemIconUrl={slug => port.iconUrl({ type: "system", slug })} actions={actions} />;
    case "listing":
      return <ListingPage key={listingRevision} client={client} id={route.id} inventory={inventory} iconUrl={iconUrl} actions={actions} />;
    default: {
      const exhaustive: never = route;
      return exhaustive;
    }
  }
}

const SECTION_LABELS: Record<StoreHomeSectionKey, string> = { forYou: "Made for you", topApps: "Top apps", newThisWeek: "New this week", madeByMatrix: "Made by Matrix" };

/** Figma 79.4: the detail page's back link names the page it returns to ("← Money"). */
function backLabel(route: Route): string {
  switch (route.kind) {
    case "category": return route.category ? storeCategoryLabel(route.category) : "All apps";
    case "section": return SECTION_LABELS[route.section];
    case "search": return "Search";
    case "my-apps": return "My apps";
    case "publishing": return "Publishing";
    case "org": return "Org store";
    default: return "Discover";
  }
}

function initialRoute(view: StoreInitialView): Route {
  return view === "my-apps" ? { kind: "my-apps" } : view === "publishing" ? { kind: "publishing" } : { kind: "discover" };
}

export function StoreView({ port, initialView = "discover" }: StoreViewProps) {
  const client = useMemo(() => createStoreClient(port), [port]);
  const [route, setRoute] = useState<Route>(() => initialRoute(initialView));
  const [home, retryHome] = useStoreLoad("home", signal => client.home(signal));
  const [inventory, refreshInventory] = useStoreLoad("inventory", signal => client.connections(signal));
  const [installing, setInstalling] = useState<StoreListingView | null>(null);
  // R-OR-1: the <Org> store tab appears for org members only.
  const [orgs] = useStoreLoad("orgs", signal => client.orgs(signal));
  const [listingRevision, setListingRevision] = useState(0);
  const [query, setQuery] = useState("");
  const onInstalled = useCallback(() => { retryHome(); setListingRevision(n => n + 1); }, [retryHome]);
  // An install hidden before it finished still flips Get to Open when it does.
  const trackInstall = useBackgroundInstalls(client, onInstalled);
  const searchRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // R-UI-3: "/" focuses Store search unless the user is typing somewhere.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    if (initialView === "search") searchRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.key !== "/" || event.metaKey || event.ctrlKey || target?.closest("input, textarea, select, [contenteditable='true']")) return;
      event.preventDefault();
      searchRef.current?.focus();
    };
    root.addEventListener("keydown", onKey);
    return () => root.removeEventListener("keydown", onKey);
  }, [initialView]);
  const submitSearch = (value: string) => {
    const q = value.trim().slice(0, 100);
    // Typing keeps a Works with filter the toolbar chip set; clearing the field returns to Discover.
    setRoute(current => q ? { kind: "search", q, ...(current.kind === "search" && current.worksWith ? { worksWith: current.worksWith } : {}) } : { kind: "discover" });
  };
  const inventoryValue = inventory.status === "ready" ? inventory.value : inventory.status === "error" ? null : undefined;
  const connectedServices = useMemo(() => storeConnectedServices(home.status === "ready" ? home.value : null, inventoryValue), [home, inventoryValue]);
  const iconUrl = (listing: StoreListingView) => port.iconUrl(storeListingIcon(listing));
  const select = (listing: StoreListingView) => setRoute(current => ({ kind: "listing", id: listing.id, from: current.kind === "listing" ? current.from : current }));
  const actions = {
    onSelect: select,
    onGet: (listing: StoreListingView) => setInstalling(listing),
    onOpen: (listing: StoreListingView) => { if (listing.launchPath) port.openApp(listing.launchPath, listing.name); },
  };

  return (
    // ph-no-capture: the Store shows member names, request reasons and who apps are shared with.
    <div className="matrix-store ph-no-capture" ref={rootRef}>
      <header className="mxst-header">
        <h1 className="mxst-header__title">Matrix Store</h1>
        <nav className="mxst-tabs" aria-label="Matrix Store">
          <button type="button" className="mxst-tab" aria-current={route.kind !== "my-apps" && route.kind !== "publishing" && route.kind !== "org" && (route.kind !== "listing" || route.from.kind !== "my-apps") ? "page" : undefined} onClick={() => setRoute({ kind: "discover" })}>Discover</button>
          <button type="button" className="mxst-tab" aria-current={route.kind === "my-apps" ? "page" : undefined} onClick={() => setRoute({ kind: "my-apps" })}>My apps</button>
          <button type="button" className="mxst-tab" aria-current={route.kind === "publishing" ? "page" : undefined} onClick={() => setRoute({ kind: "publishing" })}>Publishing</button>
          {orgs.status === "ready" && orgs.value[0] ? (
            <button type="button" className="mxst-tab" aria-current={route.kind === "org" ? "page" : undefined} onClick={() => setRoute({ kind: "org", orgId: orgs.value[0]!.id })}>{orgs.value[0].name} store</button>
          ) : null}
        </nav>
        {route.kind !== "publishing" ? (
          <StoreButton className="mxst-header__publish" variant="outline" size="sm" onClick={() => setRoute({ kind: "publishing" })}>
            <ArrowUp size={12} aria-hidden="true" />
            Publish an app
          </StoreButton>
        ) : null}
      </header>
      {route.kind === "listing" ? (
        <div className="mxst-toolbar mxst-toolbar--back">
          <button type="button" className="mxst-backlink" onClick={() => setRoute(route.from)}>
            <ArrowLeft size={14} aria-hidden="true" />
            {backLabel(route.from)}
          </button>
        </div>
      ) : route.kind === "category" ? (
        <nav className="mxst-toolbar mxst-toolbar--back" aria-label="Breadcrumb">
          <button type="button" className="mxst-backlink" onClick={() => setRoute({ kind: "discover" })}>Categories</button>
          <ChevronRight size={12} className="mxst-crumb-sep" aria-hidden="true" />
          <span className="mxst-crumb-current" aria-current="page">{route.category ? storeCategoryLabel(route.category) : "All apps"}</span>
        </nav>
      ) : <div className="mxst-toolbar">
        {route.kind !== "discover" ? (
          <StoreButton variant="ghost" size="sm" onClick={() => setRoute(route.kind === "listing" ? route.from : { kind: "discover" })}>← Back</StoreButton>
        ) : null}
        <form className="mxst-searchbox" role="search" onSubmit={event => { event.preventDefault(); submitSearch(query); }}>
          <Search size={14} className="mxst-muted" aria-hidden="true" />
          <input ref={searchRef} type="search" value={query} maxLength={100} placeholder="Search apps" aria-label="Search the Matrix Store"
            onChange={event => { setQuery(event.target.value); if (route.kind === "search" || event.target.value.trim()) submitSearch(event.target.value); }} />
          <kbd aria-hidden="true">/</kbd>
        </form>
        {route.kind === "discover" ? (
          <StoreToolbarFilters services={connectedServices}
            onCategory={category => setRoute({ kind: "category", category })}
            onWorksWith={service => { setQuery(service.name); setRoute({ kind: "search", q: service.name, worksWith: [service.id] }); }} />
        ) : null}
        <span className="mxst-muted mxst-toolbar__note">Apps run on your Matrix computer</span>
      </div>}
      <main className="mxst-body">
        <RouteBody route={route} setRoute={setRoute} client={client} port={port} home={home} retryHome={retryHome} inventory={inventoryValue}
          iconUrl={iconUrl} actions={actions} listingRevision={listingRevision} />
      </main>
      {installing ? (
        <InstallDialog
          listing={installing}
          client={client}
          port={port}
          inventory={inventoryValue}
          refreshInventory={refreshInventory}
          onInstalled={onInstalled}
          onOpen={(path, name) => port.openApp(path, name)}
          onClose={pendingJobId => { if (pendingJobId) trackInstall(pendingJobId); setInstalling(null); }}
        />
      ) : null}
    </div>
  );
}
