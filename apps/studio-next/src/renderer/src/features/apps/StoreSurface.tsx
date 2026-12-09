import { useEffect, useState, type ReactNode } from "react";
import type { StoreHome, StoreHomeSection, StoreListingView } from "@matrix-os/contracts/store";
import type { SurfaceProps } from "@/platform/feature";
import { useClient } from "@/platform/client";
import { shellContext } from "@/platform/shell-context";
import { useWorkspace } from "@/platform/workspace";
import { AppRow, Button, ErrorBanner, FilterChip, GlyphIcon, PageTabs, Pill, SearchField } from "@matrix-os/studio-ui";
import { appsApi } from "./api";
import { AppIcon } from "./AppIcon";
import { openApp } from "./actions";
import { useInstall } from "./InstallDialog";
import { CATEGORIES, categoryLabel, listingMeta } from "./model";
import { useApps } from "./store";

type View = "discover" | "mine";

/** Matrix Store (79.1 `3188:200507`, Dark 79.1d `3189:147847`, My apps 79.11): discover, install, open. */
export function StoreSurface({ tab, active }: SurfaceProps) {
  const view: View = tab.params.view === "mine" ? "mine" : "discover";
  const setView = (next: View) => useWorkspace.getState().updateTab(tab.id, { params: { ...tab.params, view: next } });
  const [home, setHome] = useState<StoreHome | null>(null);
  const [catalog, setCatalog] = useState<StoreListingView[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const installedVersion = useInstall((state) => state.completed);

  useEffect(() => {
    if (!active) return;
    let current = true;
    Promise.all([appsApi.storeHome(), appsApi.catalog()]).then(
      ([nextHome, items]) => { if (current) { setHome(nextHome); setCatalog(items); setFailed(false); } },
      (error: unknown) => {
        console.warn("[apps] store failed", error instanceof Error ? error.message : "unknown");
        if (current) setFailed(true);
      },
    );
    return () => { current = false; };
  }, [active, installedVersion]);

  const needle = query.trim().toLowerCase();
  const filtered = (catalog ?? []).filter((item) =>
    (!category || item.category === category) && (!needle || `${item.name} ${item.tagline} ${item.description} ${item.creator.name}`.toLowerCase().includes(needle)));
  const browsing = Boolean(needle || category);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface-base">
      <header className="flex h-12 shrink-0 items-center gap-6 border-b border-border-default pr-3 pl-5">
        <h1 className="type-heading text-text-primary">Matrix Store</h1>
        <PageTabs label="Store" value={view} onChange={setView} tabs={[{ value: "discover", label: "Discover" }, { value: "mine", label: "My apps" }]} />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex flex-col gap-8 px-5 py-5">
          {view === "mine" ? <MyApps /> : (
            <>
              <div className="flex items-center gap-2">
                <SearchField
                  placeholder={catalog ? `Search ${catalog.length} apps` : "Search apps"}
                  aria-label="Search the Store"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => { if (event.key === "Escape") setQuery(""); }}
                  className="w-[316px]"
                />
                {category ? <FilterChip label={`${categoryLabel(category)} ×`} selected onClick={() => setCategory(null)} /> : null}
                <span className="min-w-0 flex-1" />
                <span className="type-small text-text-faint">Apps run on your Matrix computer</span>
              </div>
              {failed && !home ? <ErrorBanner message="The Store didn’t load. Your apps still open from the sidebar." /> : null}
              {browsing ? (
                <Section title={category ? categoryLabel(category) : `Results for “${query.trim()}”`}>
                  {filtered.length ? <Grid items={filtered} /> : <span className="type-small text-text-muted">Nothing matches. Try another word or category.</span>}
                </Section>
              ) : home ? (
                <>
                  {home.featured ? <Featured listing={home.featured} /> : null}
                  <Section title="Categories">
                    <div className="grid grid-cols-8 gap-2.5">
                      {CATEGORIES.map((item) => (
                        <button key={item.id} type="button" onClick={() => setCategory(item.id)} className="flex h-[82px] flex-col items-center justify-center gap-2.5 rounded-lg border border-border-default bg-surface-base hover:bg-surface-hover">
                          <GlyphIcon glyph={item.icon} size={22} className="text-text-primary" />
                          <span className="type-small text-text-primary">{item.label}</span>
                        </button>
                      ))}
                    </div>
                  </Section>
                  <div className="grid grid-cols-[repeat(auto-fit,minmax(260px,1fr))] gap-8">
                    {([["Top apps", home.sections.topApps], ["New this week", home.sections.newThisWeek], ["Made by Matrix", home.sections.madeByMatrix]] as const)
                      .filter(([, section]) => section.status !== "hidden" && !(section.status === "ok" && section.items.length === 0))
                      .map(([title, section]) => <Column key={title} title={title} section={section} />)}
                  </div>
                </>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="type-heading text-text-primary">{title}</h2>
      {children}
    </section>
  );
}

function Featured({ listing }: { listing: StoreListingView }) {
  return (
    <section aria-label="Featured" className="flex items-center gap-8 rounded-xl bg-tint-done p-7">
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <span className="flex items-center gap-2">
          <Pill tone="brand">Featured</Pill>
          {listing.firstParty ? <span className="type-small-medium text-tint-text-done">Made by Matrix</span> : <span className="type-small text-text-muted">{listing.creator.name}</span>}
        </span>
        <span className="text-[28px] leading-9 font-medium tracking-[-0.2px] text-text-primary">{listing.name}</span>
        <span className="type-body text-text-muted">{listing.tagline}</span>
        {listing.worksWith.length ? (
          <span className="flex flex-wrap items-center gap-2">
            <span className="type-small text-text-muted">Works with</span>
            {listing.worksWith.map((service) => <Pill key={service.id}>{service.name}{service.optional ? " · optional" : ""}</Pill>)}
          </span>
        ) : null}
        <span className="flex items-center gap-3 pt-1">
          <GetButton listing={listing} variant="primary" />
          <span className="type-small text-text-muted">{listingMeta(listing)}</span>
        </span>
      </div>
      <span className="flex size-[200px] shrink-0 items-center justify-center rounded-xl bg-surface-base shadow-[var(--shadow-card)]">
        <AppIcon slug={listing.icon.type === "system" ? listing.icon.slug : undefined} name={listing.name} size={72} />
      </span>
    </section>
  );
}

function Column({ title, section }: { title: string; section: StoreHomeSection }) {
  if (section.status === "hidden") return null;
  return (
    <Section title={title}>
      {section.status === "error" ? <span className="type-small text-text-muted">This list didn’t load.</span> : (
        <div className="flex flex-col gap-4">
          {section.items.slice(0, 4).map((item) => <ListingRow key={item.id} listing={item} />)}
        </div>
      )}
    </Section>
  );
}

function Grid({ items }: { items: StoreListingView[] }) {
  return <div className="grid grid-cols-3 gap-x-8 gap-y-4">{items.map((item) => <ListingRow key={item.id} listing={item} />)}</div>;
}

function ListingRow({ listing }: { listing: StoreListingView }) {
  return (
    <AppRow
      icon={<AppIcon slug={listing.icon.type === "system" ? listing.icon.slug : undefined} name={listing.name} size={40} />}
      name={listing.name}
      pitch={listing.tagline}
      meta={listingMeta(listing)}
      action={<GetButton listing={listing} variant="secondary" />}
    />
  );
}

/** Get starts the install review (79.5); an installed app says Open and opens in its tab. */
function GetButton({ listing, variant }: { listing: StoreListingView; variant: "primary" | "secondary" }) {
  const client = useClient();
  const apps = useApps((state) => state.apps);
  const installedApp = apps.find((app) => app.slug === listing.slug);
  if (listing.installed || installedApp) {
    const launchUrl = installedApp?.launchUrl ?? listing.launchPath ?? `/apps/${listing.slug}/`;
    return <Button size="sm" variant={variant} onClick={() => openApp(shellContext(client), { slug: listing.slug, name: listing.name, launchUrl })}>Open</Button>;
  }
  return <Button size="sm" variant={variant} onClick={() => useInstall.getState().begin(listing)}>Get</Button>;
}

function MyApps() {
  const client = useClient();
  const apps = useApps((state) => state.apps);
  const status = useApps((state) => state.status);
  if (status === "error" && !apps.length) return <ErrorBanner message="Your apps didn’t load." />;
  return (
    <Section title={`On this computer · ${apps.length}`}>
      <div className="grid grid-cols-3 gap-x-8 gap-y-4">
        {apps.map((app) => (
          <AppRow
            key={app.slug}
            icon={<AppIcon slug={app.icon} name={app.name} size={40} />}
            name={app.name}
            pitch={app.description || categoryLabel(app.category)}
            meta={[categoryLabel(app.category), app.version ? `v${app.version}` : null].filter(Boolean).join(" · ")}
            action={<Button size="sm" variant="secondary" onClick={() => openApp(shellContext(client), app)}>Open</Button>}
          />
        ))}
      </div>
    </Section>
  );
}
