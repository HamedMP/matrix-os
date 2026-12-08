import { ArrowUp, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  deriveStoreIntegrationStates,
  storeCategoryLabel,
  storeErrorCopy,
  type StoreCategoryId,
  type StoreHome,
  type StoreListingView,
} from "@matrix-os/contracts/store";
import { StoreDiscover, StoreSectionPage, type StoreHomeSectionKey } from "./StoreDiscover.js";
import { InstallDialog } from "./InstallDialog.js";
import { StoreReviews } from "./StoreReviews.js";
import { MyApps } from "./MyApps.js";
import type { StoreInitialView } from "./store-launch.js";
import { Publishing } from "./Publishing.js";
import { OrgStore } from "./OrgStore.js";
import { StoreSearchPageView } from "./StoreSearch.js";
import { useStoreSearch, type StoreSearchFilters } from "./use-store-search.js";
import { StoreAppIcon, StoreAppRow, StoreGetButton, StoreIntegrationChip, StoreMeta, StoreCreatorAvatar, StoreShowMore } from "./StoreParts.js";
import { useMorePages } from "./use-more-pages.js";
import { restoreAccessCopy } from "./install-model.js";
import { useBackgroundInstalls } from "./use-background-installs.js";
import { createStoreClient, type StoreClient, type StorePort } from "./store-port.js";
import { useDelayedTrue, useStoreLoad, type Loadable, type StoreInventory } from "./use-store-data.js";
import { Button } from "../Button.js";

type Route =
  | { kind: "discover" }
  | { kind: "category"; category: StoreCategoryId | null }
  | { kind: "section"; section: StoreHomeSectionKey }
  | { kind: "search"; q: string }
  | { kind: "my-apps" }
  | { kind: "publishing" }
  | { kind: "org"; orgId: string }
  | { kind: "listing"; id: string; from: Route };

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
      <Button variant="secondary" size="sm" onClick={onRetry}>Try again</Button>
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
function CategoryPage({ client, category, refresh, iconUrl, actions }: {
  client: StoreClient; category: StoreCategoryId | null; refresh: number; iconUrl(l: StoreListingView): string;
  actions: { onSelect(l: StoreListingView): void; onGet(l: StoreListingView): void; onOpen(l: StoreListingView): void };
}) {
  const [state, retry] = useStoreLoad(`category:${category ?? "all"}:${refresh}`, signal => client.catalog(category ? { category } : {}, signal));
  const title = category ? storeCategoryLabel(category) : "All apps";
  return (
    <section aria-labelledby="mxst-category-title">
      <h2 id="mxst-category-title" className="mxst-page-title">{title}</h2>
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
      <ul className="mxst-rows mxst-rows--grid">
        {more.items.map(listing => <StoreAppRow key={listing.id} listing={listing} iconUrl={iconUrl(listing)} {...actions} />)}
      </ul>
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
    <Button variant="ghost" size="sm" aria-label={`Share ${listing.name}`} onClick={async () => {
      try { await navigator.clipboard.writeText(url); setCopied("copied"); }
      catch (error) { console.warn("[store] copy failed", error instanceof Error ? error.name : "UnknownError"); setCopied("failed"); }
    }}>{copied === "copied" ? "Link copied" : copied === "failed" ? "Couldn't copy" : "Share"}</Button>
  );
}

function ListingPage({ client, id, inventory, iconUrl, actions }: {
  client: StoreClient; id: string; inventory: StoreInventory | undefined; iconUrl(l: StoreListingView): string;
  actions: { onGet(l: StoreListingView): void; onOpen(l: StoreListingView): void };
}) {
  const [state, retry] = useStoreLoad(`listing:${id}`, signal => client.listing(id, signal));
  return render(state, retry, listing => {
    const states = deriveStoreIntegrationStates(listing.worksWith, inventory ?? null);
    const connected = states.filter(s => s.state === "connected").length;
    return (
      <article className="mxst-detail" aria-labelledby="mxst-detail-title">
        <header className="mxst-detail__head">
          <StoreAppIcon src={iconUrl(listing)} name={listing.name} size={72} />
          <div className="mxst-detail__title">
            <h2 id="mxst-detail-title">{listing.name}</h2>
            <p className="mxst-muted">{listing.tagline}</p>
            <p className="mxst-detail__by"><StoreCreatorAvatar creator={listing.creator} /> <StoreMeta listing={listing} withCategory /> <span className="mxst-muted">· v{listing.version}</span></p>
          </div>
          <div className="mxst-detail__actions">
            <ShareButton listing={listing} />
            <StoreGetButton listing={listing} {...actions} />
          </div>
        </header>
        {/* R-DT-3: "N of M connected" only when M > 0 and the inventory is known. */}
        {listing.worksWith.length > 0 ? (
          <section aria-labelledby="mxst-works-with">
            <h3 id="mxst-works-with" className="mxst-section-title">Works with{inventory ? ` · ${connected} of ${listing.worksWith.length} connected` : ""}</h3>
            <ul className="mxst-works">
              {listing.worksWith.map((service, index) => (
                <li key={service.id}><StoreIntegrationChip service={service} state={states[index]?.state ?? "unknown"} /></li>
              ))}
            </ul>
            {/* Codex r4 P1-2: connecting later doesn't widen an installed app's grant (re-consent is unbuilt). */}
            <p className="mxst-muted">Missing one? You can still install it with limited access. {restoreAccessCopy(["it"])}</p>
          </section>
        ) : null}
        <StoreReviews client={client} listing={listing} />
        <section aria-labelledby="mxst-about">
          <h3 id="mxst-about" className="mxst-section-title">About</h3>
          <p>{listing.description}</p>
          {listing.highlights.length > 0 ? <ul className="mxst-highlights">{listing.highlights.map(h => <li key={h}>{h}</li>)}</ul> : null}
        </section>
        <section aria-labelledby="mxst-versions">
          <h3 id="mxst-versions" className="mxst-section-title">Version</h3>
          <p className="mxst-muted">Version {listing.version} · updated {new Date(listing.updatedAt).toLocaleDateString()}</p>
        </section>
        <section aria-labelledby="mxst-where">
          <h3 id="mxst-where" className="mxst-section-title">Where it runs</h3>
          <p className="mxst-muted">On your Matrix computer, in the sandboxed app runtime. Its data lives in your Matrix database, not the creator's.</p>
        </section>
      </article>
    );
  });
}

function SearchRoute({ client, q, refresh, inventory, iconUrl, onBuild, actions }: {
  client: StoreClient; q: string; refresh: number; inventory: StoreInventory | undefined; iconUrl(l: StoreListingView): string; onBuild(prompt: string): void;
  actions: { onSelect(l: StoreListingView): void; onGet(l: StoreListingView): void; onOpen(l: StoreListingView): void };
}) {
  const [filters, setFilters] = useState<StoreSearchFilters>({ category: null, worksWith: [], readyFirst: false });
  const [state, retry] = useStoreSearch(client, q, filters, refresh);
  const match = state.status === "ready" ? state.page.match : "all";
  const fetchMore = useCallback((cursor: string, signal: AbortSignal) => client.search({
    q, match, cursor, ...(filters.category ? { category: filters.category } : {}), ...(filters.worksWith.length ? { worksWith: filters.worksWith } : {}),
  }, signal), [client, q, match, filters.category, filters.worksWith]);
  return <StoreSearchPageView q={q} state={state} retry={retry} filters={filters} setFilters={setFilters} inventory={inventory} iconUrl={iconUrl} onBuild={onBuild} actions={actions} fetchMore={fetchMore} />;
}

type Actions = { onSelect(l: StoreListingView): void; onGet(l: StoreListingView): void; onOpen(l: StoreListingView): void };

function RouteBody({ route, setRoute, client, port, home, retryHome, inventory, iconUrl, actions, listingRevision }: {
  route: Route; setRoute(route: Route): void; client: StoreClient; port: StorePort; home: Loadable<StoreHome & { offline?: boolean }>;
  retryHome(): void; inventory: StoreInventory | undefined; iconUrl(l: StoreListingView): string; actions: Actions; listingRevision: number;
}) {
  switch (route.kind) {
    case "discover":
      return render(home, retryHome, value => (
        <StoreDiscover home={value} onRetry={retryHome} inventory={inventory} iconUrl={iconUrl} onCategory={category => setRoute({ kind: "category", category })}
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
      return <SearchRoute client={client} q={route.q} refresh={listingRevision} inventory={inventory} iconUrl={iconUrl} onBuild={prompt => port.buildWithMatrix(prompt)} actions={actions} />;
    case "category":
      return <CategoryPage client={client} category={route.category} refresh={listingRevision} iconUrl={iconUrl} actions={actions} />;
    case "listing":
      return <ListingPage key={listingRevision} client={client} id={route.id} inventory={inventory} iconUrl={iconUrl} actions={actions} />;
    default: {
      const exhaustive: never = route;
      return exhaustive;
    }
  }
}

function initialRoute(view: StoreInitialView, listingId?: string): Route {
  const from: Route = view === "my-apps" ? { kind: "my-apps" } : view === "publishing" ? { kind: "publishing" } : { kind: "discover" };
  return listingId ? { kind: "listing", id: listingId, from } : from;
}

export function StoreView({ port, initialView = "discover", initialListingId }: StoreViewProps) {
  const client = useMemo(() => createStoreClient(port), [port]);
  const [route, setRoute] = useState<Route>(() => initialRoute(initialView, initialListingId));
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
    setRoute(q ? { kind: "search", q } : { kind: "discover" });
  };
  const inventoryValue = inventory.status === "ready" ? inventory.value : inventory.status === "error" ? null : undefined;
  const iconUrl = (listing: StoreListingView) => port.iconUrl(listing.icon);
  const select = (listing: StoreListingView) => setRoute(current => ({ kind: "listing", id: listing.id, from: current.kind === "listing" ? current.from : current }));
  const actions = {
    onSelect: select,
    onGet: (listing: StoreListingView) => setInstalling(listing),
    onOpen: (listing: StoreListingView) => { if (listing.launchPath) port.openApp(listing.launchPath, listing.name); },
  };

  return (
    <div className="matrix-store" ref={rootRef}>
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
          <Button className="mxst-header__publish" variant="outline" size="sm" onClick={() => setRoute({ kind: "publishing" })}>
            <ArrowUp size={12} aria-hidden="true" />
            Publish an app
          </Button>
        ) : null}
      </header>
      <div className="mxst-toolbar">
        {route.kind !== "discover" ? (
          <Button variant="ghost" size="sm" onClick={() => setRoute(route.kind === "listing" ? route.from : { kind: "discover" })}>← Back</Button>
        ) : null}
        <form className="mxst-searchbox" role="search" onSubmit={event => { event.preventDefault(); submitSearch(query); }}>
          <Search size={14} className="mxst-muted" aria-hidden="true" />
          <input ref={searchRef} type="search" value={query} maxLength={100} placeholder="Search apps" aria-label="Search the Matrix Store"
            onChange={event => { setQuery(event.target.value); if (route.kind === "search" || event.target.value.trim()) submitSearch(event.target.value); }} />
          <kbd aria-hidden="true">/</kbd>
        </form>
        <span className="mxst-muted mxst-toolbar__note">Apps run on your Matrix computer</span>
      </div>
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
          onBackgroundJob={trackInstall}
        />
      ) : null}
    </div>
  );
}
