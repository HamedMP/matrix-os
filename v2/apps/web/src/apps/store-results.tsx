import { AppCategory, AppIntegration, type InstalledApp, type StoreApp } from "@mos/client";
import { StoreCategory } from "@mos/ui/components/store-category";
import { Button } from "@mos/ui/components/button";
import { SearchInput } from "@mos/ui/components/search-field";
import { Select } from "@mos/ui/components/select";
import { StateMessage } from "@mos/ui/components/state-message";
import { Building2, Search, Sparkles } from "lucide-react";
import { useEffect, useRef } from "react";

import { AppArtwork, integrationCopy } from "./app-presentation";
import { StoreHero } from "./store-hero";
import { StoreItem } from "./store-item";
import { appsSearchShortcut, type AppsLocation, type AppsPlaceProps } from "./place";

const categories = AppCategory.options.map((value) => ({ value, label: value }));
const integrations = AppIntegration.options.map((value) => ({ value, label: integrationCopy[value].name }));
const anyCategory = { value: "all", label: "Category" } as const;
const anyIntegration = { value: "all", label: "Works with" } as const;

type StoreProps = Pick<AppsPlaceProps, "location" | "onNavigate" | "onOpenApp" | "searchRef"> & {
  readonly catalog: readonly StoreApp[];
  readonly installed: readonly InstalledApp[];
  readonly onBuild: (idea?: string) => void;
};

const appText = (app: StoreApp) => `${app.name} ${app.description} ${app.about} ${app.category} Matrix`.toLowerCase();
const words = (query: string) => query.trim().toLowerCase().split(/\s+/).filter(Boolean);

const matching = (catalog: readonly StoreApp[], needle: readonly string[], location: AppsLocation) =>
  catalog.filter(
    (app) =>
      needle.every((word) => appText(app).includes(word)) &&
      (!location.category || app.category === location.category) &&
      (!location.integration || app.integrations.includes(location.integration)) &&
      (!location.orgOnly || app.sharing.kind === "organization"),
  );

export const StoreResults = ({
  catalog,
  installed,
  location,
  onNavigate,
  onOpenApp,
  onBuild,
  searchRef,
}: StoreProps) => {
  const localRef = useRef<HTMLInputElement>(null);
  const ref = searchRef ?? localRef;
  const focusOnEntry = location.query !== undefined;
  useEffect(() => {
    if (focusOnEntry) ref.current?.focus();
  }, [focusOnEntry, ref]);
  const query = location.query?.trim() ?? "";
  const needle = words(query);
  const filtered = Boolean(query || location.category || location.integration || location.orgOnly);
  const results = matching(catalog, needle, location);
  const localMatches =
    query && !location.category && !location.integration && !location.orgOnly
      ? installed.filter(
          (app) => app.kind === "folder" && needle.every((word) => app.name.toLowerCase().includes(word)),
        )
      : [];
  const resultCount = results.length + localMatches.length;
  const closeMatches =
    filtered && needle.length && !resultCount
      ? catalog.filter((app) => needle.some((word) => appText(app).includes(word))).slice(0, 3)
      : [];
  const featured = catalog.find((app) => app.featured) ?? catalog[0];
  const availableCategories = categories.filter(({ value }) => catalog.some((app) => app.category === value));
  const availableIntegrations = integrations.filter(({ value }) =>
    catalog.some((app) => app.integrations.includes(value)),
  );
  const details = (app: StoreApp, install = false) =>
    onNavigate({ ...location, appId: app.id, install: install || undefined });
  const installedApp = (app: StoreApp) => installed.find((candidate) => candidate.id === app.id);
  const get = (app: StoreApp) => {
    const existing = installedApp(app);
    if (existing) onOpenApp(existing);
    else details(app, true);
  };
  const clear = () => onNavigate({ view: "store", computerId: location.computerId });
  const itemProps = (app: StoreApp) => ({
    app,
    installed: Boolean(installedApp(app)),
    onDetails: () => details(app),
    onGet: () => get(app),
  });

  return (
    <div className="space-y-7">
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-90 min-w-0 max-w-full">
          <SearchInput
            ref={ref}
            label="Search apps"
            placeholder="Search Matrix Store"
            shortcut={appsSearchShortcut}
            value={location.query ?? ""}
            onValueChange={(value) => onNavigate({ ...location, query: value }, { replace: true })}
          />
        </div>
        {availableCategories.length ? (
          <Select
            label="Category"
            hideLabel
            variant="chip"
            options={[anyCategory, ...availableCategories]}
            value={location.category ?? "all"}
            onValueChange={(value) => onNavigate({ ...location, category: value === "all" ? undefined : value })}
          />
        ) : null}
        {availableIntegrations.length ? (
          <Select
            label="Works with"
            hideLabel
            variant="chip"
            options={[anyIntegration, ...availableIntegrations]}
            value={location.integration ?? "all"}
            onValueChange={(value) => onNavigate({ ...location, integration: value === "all" ? undefined : value })}
          />
        ) : null}
        {catalog.some((app) => app.sharing.kind === "organization") ? (
          <Button
            aria-pressed={Boolean(location.orgOnly)}
            title="Org only · ↵"
            onClick={() => onNavigate({ ...location, orgOnly: !location.orgOnly })}
          >
            <Building2 />
            Org only
          </Button>
        ) : null}
        {filtered ? (
          <Button variant="ghost" className="ml-auto" title="Clear filters · ↵" onClick={clear}>
            Clear filters
          </Button>
        ) : null}
      </div>
      {filtered ? (
        resultCount ? (
          <section className="space-y-2" aria-label="Search results">
            <h1 className="pb-2 text-heading">
              {resultCount} {resultCount === 1 ? "app" : "apps"}
              {query ? ` for “${query}”` : ""}
            </h1>
            {results.map((app) => (
              <StoreItem key={app.id} {...itemProps(app)} appearance="result" />
            ))}
            {localMatches.map((app) => (
              <article key={app.id} className="flex min-h-25 items-center gap-4 rounded-lg border border-border p-4">
                <span className="grid size-11 shrink-0 place-items-center text-muted-foreground">
                  <AppArtwork app={app} />
                </span>
                <div className="min-w-0 flex-1">
                  <h3 className="font-medium">{app.name}</h3>
                  <p className="text-small text-muted-foreground">Local folder</p>
                </div>
                <Button title={`Open ${app.name} · ↵`} onClick={() => onOpenApp(app)}>
                  Open
                </Button>
              </article>
            ))}
          </section>
        ) : (
          <>
            <StateMessage
              icon={<Search />}
              title={query ? `No apps for “${query}”` : "No matching apps"}
              body="Try fewer words, clear filters, or build it."
              action={
                <>
                  <Button size="md" onClick={clear} title="Clear filters · ↵">
                    Clear filters
                  </Button>
                  <Button size="md" variant="primary" title="Build it with Matrix · ↵" onClick={() => onBuild(query)}>
                    <Sparkles />
                    Build it with Matrix
                  </Button>
                </>
              }
            />
            {closeMatches.length ? (
              <section className="space-y-3">
                <h2 className="text-heading">Close matches</h2>
                <div className="grid gap-3 md:grid-cols-3">
                  {closeMatches.map((app) => (
                    <StoreItem key={app.id} {...itemProps(app)} appearance="compact" />
                  ))}
                </div>
              </section>
            ) : null}
          </>
        )
      ) : featured ? (
        <>
          <StoreHero
            app={featured}
            installed={Boolean(installedApp(featured))}
            onGet={() => get(featured)}
            onDetails={() => details(featured)}
          />
          <section className="space-y-5">
            <h2 className="text-heading">Categories</h2>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-8">
              {availableCategories.map(({ value, label }) => {
                const representative = catalog.find((app) => app.category === value);
                return (
                  <StoreCategory
                    key={value}
                    label={label}
                    icon={
                      representative ? (
                        <span className="size-8">
                          <AppArtwork app={representative} />
                        </span>
                      ) : null
                    }
                    onClick={() => onNavigate({ ...location, category: value })}
                  />
                );
              })}
            </div>
          </section>
          <section className="space-y-5">
            <div>
              <h2 className="text-heading">Made by Matrix</h2>
              <p className="text-small text-muted-foreground">Built-in apps available on this computer.</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {catalog
                .filter((app) => app.id !== featured.id)
                .map((app) => (
                  <StoreItem key={app.id} {...itemProps(app)} appearance="card" />
                ))}
            </div>
          </section>
        </>
      ) : (
        <StateMessage icon={<Search />} title="No apps available" body="Choose a computer that can run Matrix apps." />
      )}
    </div>
  );
};
