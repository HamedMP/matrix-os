import { ArrowLeft, ArrowUp, ChevronRight, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  storeCategoryLabel,
  storeErrorCopy,
  type StoreCategoryId,
  type StoreHome,
  type StoreInstallJob,
  type StoreInstallSource,
  type StoreListingView,
} from "@matrix-os/contracts/store";
import { storeInstallSource } from "./store-install-source.js";
import { CATEGORY_BLURB, CategoryIcon, StoreDiscover, StoreSectionPage, type StoreHomeSectionKey } from "./StoreDiscover.js";
import { InstallDialog } from "./InstallDialog.js";
import { StoreInstalledToast, type StoreInstalledAnnouncement } from "./StoreInstalledToast.js";
import { StoreReviews } from "./StoreReviews.js";
import { MyApps } from "./MyApps.js";
import type { StoreInitialView } from "./store-launch.js";
import { Publishing } from "./Publishing.js";
import { OrgStore } from "./OrgStore.js";
import { StoreSearchPageView } from "./StoreSearch.js";
import { useStoreSearch, type StoreSearchFilters } from "./use-store-search.js";
import { StoreAppTile, StoreButton, StoreShowMore } from "./StoreParts.js";
import { useMorePages } from "./use-more-pages.js";
import { StoreListingDetail } from "./StoreListingDetail.js";
import { StoreToolbarFilters } from "./StoreToolbarFilters.js";
import { storeConnectedServices, storeServiceNames } from "./toolbar-services.js";
import { useBackgroundInstalls } from "./use-background-installs.js";
import { createStoreClient, type StoreAppPlacement, type StoreClient, type StorePort } from "./store-port.js";
import { useDelayedTrue, useStoreLoad, type Loadable, type StoreInventory } from "./use-store-data.js";
import { storeListingIcon } from "./store-format.js";

type Route =
  | { kind: "discover" }
  | { kind: "category"; category: StoreCategoryId | null }
  | { kind: "section"; section: StoreHomeSectionKey }
  /** The route holds the page's filters, so Back from a listing returns to them as they were. */
  | { kind: "search"; q: string; filters?: StoreSearchFilters }
  | { kind: "my-apps" }
  | { kind: "publishing" }
  | { kind: "org"; orgId: string }
  /** `source`: where the opener says the owner found it (a shared link, Made for you), when its page alone does not. */
  | { kind: "listing"; id: string; from: Route; source?: StoreInstallSource };

export interface StoreViewProps {
  port: StorePort;
  /** The view a launch opens (⌘K "My apps", "Publish an app", "Search the Store"). */
  initialView?: StoreInitialView;
  /** A share link's listing: the Store opens on its detail, and Back leads to `initialView`. */
  initialListingId?: string;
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

/**
 * R-DT-6: copies the listing's link exactly as the Store issued it (`permalink`); the state message
 * is the only feedback. A link is never built here from the slug or creator: two publishers can use
 * one slug, so it could open someone else's app. Without a link from the Store there is no Share.
 */
function ShareButton({ listing }: { listing: StoreListingView }) {
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");
  const url = listing.permalink;
  if (!url) return null;
  return (
    <StoreButton variant="ghost" size="sm" aria-label={`Share ${listing.name}`} onClick={async () => {
      try { await navigator.clipboard.writeText(url); setCopied("copied"); }
      catch (error) { console.warn("[store] copy failed", error instanceof Error ? error.name : "UnknownError"); setCopied("failed"); }
    }}>{copied === "copied" ? "Link copied" : copied === "failed" ? "Couldn't copy" : "Share"}</StoreButton>
  );
}

function ListingPage({ client, id, inventory, iconUrl, actions }: {
  client: StoreClient; id: string; inventory: StoreInventory | undefined; iconUrl(l: StoreListingView): string;
  actions: { onGet(l: StoreListingView): void; onOpen(l: StoreListingView): void; onUpdateSystem?(): void };
}) {
  const [state, retry] = useStoreLoad(`listing:${id}`, signal => client.listing(id, signal));
  return render(state, retry, listing => (
    <StoreListingDetail listing={listing} inventory={inventory} iconUrl={iconUrl} onGet={actions.onGet} onOpen={actions.onOpen} onUpdateSystem={actions.onUpdateSystem}
      share={<ShareButton listing={listing} />} reviews={<StoreReviews client={client} listing={listing} />} />
  ));
}

const NO_FILTERS: StoreSearchFilters = { category: null, worksWith: [], readyFirst: false };

function SearchRoute({ client, q, filters, onFilters, refresh, inventory, iconUrl, onBuild, actions, home, onNothingLeft }: {
  /** A filter-only search whose last filter was turned off: there is nothing left to search for. */
  onNothingLeft(): void;
  filters: StoreSearchFilters; onFilters(next: StoreSearchFilters): void;
  client: StoreClient; q: string; refresh: number; inventory: StoreInventory | undefined; iconUrl(l: StoreListingView): string; onBuild(prompt: string): void;
  home: StoreHome | null;
  actions: { onSelect(l: StoreListingView): void; onGet(l: StoreListingView): void; onOpen(l: StoreListingView): void };
}) {
  const [state, retry] = useStoreSearch(client, q, filters, refresh);
  const serviceNames = useMemo(() => storeServiceNames(home), [home]);
  const match = state.status === "ready" ? state.page.match : "all";
  const fetchMore = useCallback((cursor: string, signal: AbortSignal) => client.search({
    q, match, cursor, ...(filters.category ? { category: filters.category } : {}), ...(filters.worksWith.length ? { worksWith: filters.worksWith } : {}),
  }, signal), [client, q, match, filters.category, filters.worksWith]);
  const updateFilters = (next: StoreSearchFilters) => {
    if (!q.trim() && next.category === null && next.worksWith.length === 0) onNothingLeft();
    else onFilters(next);
  };
  return <StoreSearchPageView q={q} state={state} retry={retry} filters={filters} setFilters={updateFilters} inventory={inventory} serviceNames={serviceNames} iconUrl={iconUrl} onBuild={onBuild} actions={actions} fetchMore={fetchMore} />;
}

type Actions = { onSelect(l: StoreListingView): void; onGet(l: StoreListingView): void; onOpen(l: StoreListingView): void; onUpdateSystem?(): void };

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
      return <MyApps refresh={listingRevision} client={client} port={port} inventory={inventory} onBrowse={() => setRoute({ kind: "discover" })} onChanged={retryHome}
        onOpenListing={id => setRoute({ kind: "listing", id, from: route })} />;
    case "search":
      return <SearchRoute client={client} q={route.q} filters={route.filters ?? NO_FILTERS} onFilters={filters => setRoute({ ...route, filters })} refresh={listingRevision} inventory={inventory} iconUrl={iconUrl} onBuild={prompt => port.buildWithMatrix(prompt)} actions={actions}
        home={home.status === "ready" ? home.value : null} onNothingLeft={() => setRoute({ kind: "discover" })} />;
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

function initialRoute(view: StoreInitialView, listingId?: string): Route {
  const from: Route = view === "my-apps" ? { kind: "my-apps" } : view === "publishing" ? { kind: "publishing" } : { kind: "discover" };
  return listingId ? { kind: "listing", id: listingId, from, source: "link" } : from;
}

/**
 * R-IN-12 (79.9): a finished install is announced, with its icon when the Store has the listing, and
 * names only the placement the host confirmed. `rememberIcon` keeps a bounded few recent icons.
 */
function useInstallAnnouncement(port: StorePort, onFinished: () => void) {
  const [announced, setAnnounced] = useState<StoreInstalledAnnouncement | null>(null);
  const icons = useRef(new Map<string, string>());
  const onInstalled = useCallback((job: StoreInstallJob) => {
    onFinished();
    const launchPath = job.launchPath;
    if (!launchPath) return;
    const announce = (placement: StoreAppPlacement | null) => setAnnounced({ id: job.id, name: job.name, launchPath, iconUrl: icons.current.get(job.listingId) ?? "", placement });
    if (!port.placeInstalledApp) { announce(null); return; }
    port.placeInstalledApp(launchPath).then(announce, (error: unknown) => {
      console.warn("[store] placing the new app failed", error instanceof Error ? error.name : "UnknownError");
      announce(null);
    });
  }, [onFinished, port]);
  const dismiss = useCallback((id: string) => setAnnounced(current => current?.id === id ? null : current), []);
  const rememberIcon = (listingId: string, url: string) => {
    icons.current.set(listingId, url);
    if (icons.current.size > 32) icons.current.delete(icons.current.keys().next().value!);
  };
  return { announced, dismiss, onInstalled, rememberIcon };
}

/** R-UI-3: "/" focuses Store search unless the user is typing somewhere. */
function useSlashFocus(rootRef: { current: HTMLDivElement | null }, searchRef: { current: HTMLInputElement | null }, focusNow: boolean) {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    if (focusNow) searchRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.key !== "/" || event.metaKey || event.ctrlKey || target?.closest("input, textarea, select, [contenteditable='true']")) return;
      event.preventDefault();
      searchRef.current?.focus();
    };
    root.addEventListener("keydown", onKey);
    return () => root.removeEventListener("keydown", onKey);
  }, [rootRef, searchRef, focusNow]);
}

/** Discover is the current tab for every browse route, and for a listing opened from one. */
function onDiscoverTab(route: Route): boolean {
  if (route.kind === "my-apps" || route.kind === "publishing" || route.kind === "org") return false;
  return route.kind !== "listing" || route.from.kind !== "my-apps";
}

/** The Store header: title, the section tabs (with the owner's org store when there is one) and Publish. */
function StoreHeader({ route, setRoute, org }: { route: Route; setRoute(route: Route): void; org: { id: string; name: string } | null }) {
  const tab = (label: string, current: boolean, next: Route) => (
    <button type="button" className="mxst-tab" aria-current={current ? "page" : undefined} onClick={() => setRoute(next)}>{label}</button>
  );
  return (
    <header className="mxst-header">
      <h1 className="mxst-header__title">Matrix Store</h1>
      <nav className="mxst-tabs" aria-label="Matrix Store">
        {tab("Discover", onDiscoverTab(route), { kind: "discover" })}
        {tab("My apps", route.kind === "my-apps", { kind: "my-apps" })}
        {tab("Publishing", route.kind === "publishing", { kind: "publishing" })}
        {org ? tab(`${org.name} store`, route.kind === "org", { kind: "org", orgId: org.id }) : null}
      </nav>
      {route.kind !== "publishing" ? (
        <StoreButton className="mxst-header__publish" variant="outline" size="sm" onClick={() => setRoute({ kind: "publishing" })}>
          <ArrowUp size={12} aria-hidden="true" />
          Publish an app
        </StoreButton>
      ) : null}
    </header>
  );
}

/**
 * The toolbar: a listing gets a named back link (79.4) and a category page a breadcrumb (79.3); every
 * other page has Back off Discover, Store search ("/" focuses it), and on Discover the Category and
 * Works with filters.
 */
function StoreToolbar({ route, setRoute, query, onQuery, submitSearch, searchRef, services }: {
  route: Route; setRoute(route: Route): void; query: string; onQuery(value: string): void; submitSearch(value: string): void;
  searchRef: { current: HTMLInputElement | null }; services: Parameters<typeof StoreToolbarFilters>[0]["services"];
}) {
  if (route.kind === "listing") {
    return (
      <div className="mxst-toolbar mxst-toolbar--back">
        <button type="button" className="mxst-backlink" aria-label={`Back to ${backLabel(route.from)}`} onClick={() => setRoute(route.from)}>
          <ArrowLeft size={14} aria-hidden="true" />
          {backLabel(route.from)}
        </button>
      </div>
    );
  }
  if (route.kind === "category") {
    return (
      <nav className="mxst-toolbar mxst-toolbar--back" aria-label="Breadcrumb">
        <button type="button" className="mxst-backlink" onClick={() => setRoute({ kind: "discover" })}>Categories</button>
        <ChevronRight size={12} className="mxst-crumb-sep" aria-hidden="true" />
        <span className="mxst-crumb-current" aria-current="page">{route.category ? storeCategoryLabel(route.category) : "All apps"}</span>
      </nav>
    );
  }
  return (
    <div className="mxst-toolbar">
      {route.kind !== "discover" ? (
        <StoreButton variant="ghost" size="sm" onClick={() => setRoute({ kind: "discover" })}>← Back</StoreButton>
      ) : null}
      <form className="mxst-searchbox" role="search" onSubmit={event => { event.preventDefault(); submitSearch(query); }}>
        <Search size={14} className="mxst-muted" aria-hidden="true" />
        <input ref={searchRef} type="search" value={query} maxLength={100} placeholder="Search apps" aria-label="Search the Matrix Store"
          onChange={event => { onQuery(event.target.value); if (route.kind === "search" || event.target.value.trim()) submitSearch(event.target.value); }} />
        <kbd aria-hidden="true">/</kbd>
      </form>
      {route.kind === "discover" ? (
        <StoreToolbarFilters services={services}
          onCategory={category => setRoute({ kind: "category", category })}
          onWorksWith={service => { onQuery(""); setRoute({ kind: "search", q: "", filters: { ...NO_FILTERS, worksWith: [service.id] } }); }} />
      ) : null}
      <span className="mxst-muted mxst-toolbar__note">Apps run on your Matrix computer</span>
    </div>
  );
}

export function StoreView({ port, initialView = "discover", initialListingId }: StoreViewProps) {
  const client = useMemo(() => createStoreClient(port), [port]);
  const [route, setRoute] = useState<Route>(() => initialRoute(initialView, initialListingId));
  const [home, retryHome] = useStoreLoad("home", signal => client.home(signal));
  const [inventory, refreshInventory] = useStoreLoad("inventory", signal => client.connections(signal));
  const [installing, setInstalling] = useState<{ listing: StoreListingView; source: StoreInstallSource } | null>(null);
  // R-OR-1: the <Org> store tab appears for org members only.
  const [orgs] = useStoreLoad("orgs", signal => client.orgs(signal));
  const [listingRevision, setListingRevision] = useState(0);
  const [query, setQuery] = useState("");
  const onFinished = useCallback(() => { retryHome(); setListingRevision(n => n + 1); }, [retryHome]);
  const { announced, dismiss: dismissAnnouncement, onInstalled, rememberIcon } = useInstallAnnouncement(port, onFinished);
  // An install hidden before it finished still flips Get to Open when it does.
  const trackInstall = useBackgroundInstalls(client, onInstalled);
  const searchRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  useSlashFocus(rootRef, searchRef, initialView === "search");
  const submitSearch = (value: string) => {
    const q = value.trim().slice(0, 100);
    // Typing keeps a Works with filter the toolbar chip set; clearing the field returns to Discover.
    setRoute(current => q ? { kind: "search", q, ...(current.kind === "search" && current.filters ? { filters: current.filters } : {}) } : { kind: "discover" });
  };
  const inventoryValue = inventory.status === "ready" ? inventory.value : inventory.status === "error" ? null : undefined;
  const connectedServices = useMemo(() => storeConnectedServices(home.status === "ready" ? home.value : null, inventoryValue), [home, inventoryValue]);
  const iconUrl = (listing: StoreListingView) => port.iconUrl(storeListingIcon(listing));
  const select = (listing: StoreListingView, source?: StoreInstallSource) => setRoute(current => ({
    kind: "listing", id: listing.id, from: current.kind === "listing" ? current.from : current, ...(source ? { source } : {}),
  }));
  const actions = {
    onSelect: select,
    onGet: (listing: StoreListingView, source?: StoreInstallSource) => {
      rememberIcon(listing.id, iconUrl(listing));
      setInstalling({ listing, source: source ?? storeInstallSource(route) });
    },
    onOpen: (listing: StoreListingView) => { if (listing.launchPath) port.openApp(listing.launchPath, listing.name); },
    // R-ER-4: a release this computer is too old for offers the host's system update, when it has one.
    ...(port.updateSystem ? { onUpdateSystem: () => port.updateSystem?.() } : {}),
  };

  return (
    // ph-no-capture: the Store shows member names, request reasons and who apps are shared with.
    <div className="matrix-store ph-no-capture" ref={rootRef}>
      <StoreHeader route={route} setRoute={setRoute} org={orgs.status === "ready" ? orgs.value[0] ?? null : null} />
      <StoreToolbar route={route} setRoute={setRoute} query={query} onQuery={setQuery} submitSearch={submitSearch} searchRef={searchRef} services={connectedServices} />
      <main className="mxst-body">
        <RouteBody route={route} setRoute={setRoute} client={client} port={port} home={home} retryHome={retryHome} inventory={inventoryValue}
          iconUrl={iconUrl} actions={actions} listingRevision={listingRevision} />
      </main>
      {installing ? (
        <InstallDialog
          listing={installing.listing}
          source={installing.source}
          client={client}
          port={port}
          inventory={inventoryValue}
          refreshInventory={refreshInventory}
          onInstalled={onInstalled}
          onOpen={(path, name) => port.openApp(path, name)}
          onClose={(pendingJobId, last) => { if (pendingJobId) trackInstall(pendingJobId, last); setInstalling(null); }}
          onBackgroundJob={trackInstall}
        />
      ) : null}
      {announced ? <StoreInstalledToast key={announced.id} announcement={announced} onDismiss={dismissAnnouncement} onUndo={port.removeInstalledPlacement?.bind(port)} /> : null}
    </div>
  );
}
