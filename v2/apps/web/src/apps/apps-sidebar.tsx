import type { InstalledApp } from "@mos/client";
import { SearchField } from "@mos/ui/components/search-field";
import { SidebarRow } from "@mos/ui/components/sidebar-row";
import { Plus } from "lucide-react";
import type { ReactNode } from "react";

import { AppArtwork, lastOpenedLabel, sharingLabel } from "./app-presentation";
import matrixStoreIcon from "./assets/matrix-store.png";
import { appsNewShortcut, appsSearchShortcut, appsView, useAppsComputer, type AppsPlaceProps } from "./place";

const Group = ({ label, children }: { readonly label: string; readonly children: ReactNode }) => (
  <section aria-label={label} className="pt-2">
    <h2 className="px-2 pt-1 pb-0.5 text-overline text-faint-foreground uppercase">{label}</h2>
    {children}
  </section>
);

export const AppsSidebar = (props: AppsPlaceProps & { readonly activeApp?: InstalledApp }) => {
  const { location, onNavigate, onNewApp, onOpenApp, searchRef, renderStoreLink, activeApp } = props;
  const { computer, installed } = useAppsComputer(location);
  const store = { computerId: computer?.id, view: "store" } as const;
  const selected = (app: InstalledApp) => activeApp?.id === app.id && activeApp.computerId === app.computerId;
  const search = () => {
    if (searchRef?.current) searchRef.current.focus();
    else onNavigate({ ...store, query: "" });
  };
  const recent = installed
    .filter((app) => app.lastOpenedAt)
    .toSorted((a, b) => (b.lastOpenedAt ?? "").localeCompare(a.lastOpenedAt ?? ""))
    .slice(0, 5);
  const mine = installed.filter((app) => app.sharing.kind === "personal");
  const org = installed.filter((app) => app.sharing.kind === "organization");
  const shared = installed.filter((app) => app.sharing.kind === "shared");
  const teams = [
    ...new Set(
      org.flatMap((app) => (app.sharing.kind === "organization" ? [app.sharing.team ?? app.sharing.name] : [])),
    ),
  ];
  const row = (app: InstalledApp, meta?: string) => (
    <SidebarRow
      key={app.id}
      label={app.name}
      icon={<AppArtwork app={app} small />}
      meta={meta}
      selected={selected(app)}
      title={`${app.name} · ↵`}
      onClick={() => onOpenApp(app)}
    />
  );
  const empty = (message: string) => <p className="px-2 py-1 text-caption text-muted-foreground">{message}</p>;

  return (
    <nav aria-label="Apps" className="flex min-h-0 w-full flex-col pt-0.5 pb-2">
      <div className="shrink-0 px-2 pb-0.5">
        <SearchField placeholder="Search apps" shortcut={appsSearchShortcut} onOpen={search} />
        {computer ? (
          <SidebarRow
            icon={<Plus />}
            label="New app"
            meta="opens the agent"
            title={`New app · ${appsNewShortcut}`}
            onClick={() => onNewApp(computer.id)}
          />
        ) : null}
        <SidebarRow
          icon={<img src={matrixStoreIcon} alt="" width={16} height={16} className="size-4 shrink-0 object-contain" />}
          label="Matrix Store"
          meta="browse and install"
          selected={!activeApp && appsView(location) === "store"}
          title="Matrix Store · ↵"
          {...(renderStoreLink ? { render: renderStoreLink(store) } : { onClick: () => onNavigate(store) })}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2">
        <Group label="Recently used">
          {recent.length ? recent.map((app) => row(app, lastOpenedLabel(app.lastOpenedAt))) : empty("No recent apps")}
        </Group>
        <Group label="Mine">{mine.length ? mine.map((app) => row(app)) : empty("No apps yet")}</Group>
        <Group label="Org apps">
          {teams.length
            ? teams.map((team) => (
                <div key={team}>
                  <h3 className="px-4 pt-1 text-caption text-muted-foreground">{team}</h3>
                  {org
                    .filter(
                      (app) => app.sharing.kind === "organization" && (app.sharing.team ?? app.sharing.name) === team,
                    )
                    .map((app) => row(app))}
                </div>
              ))
            : empty("No org apps")}
        </Group>
        <Group label="Shared with me">
          {shared.length ? shared.map((app) => row(app, sharingLabel(app.sharing))) : empty("No shared apps")}
        </Group>
      </div>
    </nav>
  );
};
