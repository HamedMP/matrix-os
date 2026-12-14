import type { InstalledApp, StoreApp } from "@mos/client";
import { Button } from "@mos/ui/components/button";
import { PageTabs } from "@mos/ui/components/page-tabs";
import { Select } from "@mos/ui/components/select";
import { StateMessage } from "@mos/ui/components/state-message";
import { AppWindow, Monitor, RefreshCw, WifiOff } from "lucide-react";
import { useState } from "react";

import { AppDetail } from "./app-detail";
import { AppArtwork } from "./app-presentation";
import { MyApps } from "./my-apps";
import { appsView, useAppsComputer, useOnline, type AppsLocation, type AppsPlaceProps } from "./place";
import { StoreItem } from "./store-item";
import { StoreResults } from "./store-results";

const views = [
  { value: "store", label: "Discover" },
  { value: "mine", label: "My apps" },
] as const;

const Offline = ({
  catalog,
  installed,
  onNavigate,
  onOpenApp,
  location,
  onRetry,
}: Pick<AppsPlaceProps, "location" | "onNavigate" | "onOpenApp"> & {
  readonly catalog: readonly StoreApp[];
  readonly installed: readonly InstalledApp[];
  readonly onRetry: () => boolean;
}) => {
  const [retried, setRetried] = useState(false);
  const cached = catalog.filter((app) => !installed.some((entry) => entry.id === app.id));
  return (
    <div className="space-y-6">
      <div role="status" className="flex flex-wrap items-center gap-3 rounded-xl bg-muted p-4">
        <WifiOff className="size-4 text-muted-foreground" />
        <div className="flex-1">
          <p className="font-semibold">You’re offline</p>
          <p className="text-small text-muted-foreground">
            {retried
              ? "Still offline. Reconnect this computer to install apps."
              : "You can browse bundled apps. Installs require a connection."}
          </p>
        </div>
        <Button title="Try again · ↵" onClick={() => setRetried(!onRetry())}>
          <RefreshCw />
          Try again
        </Button>
      </div>
      {installed.length ? (
        <section className="space-y-3">
          <h1 className="text-heading">Installed apps</h1>
          <div className="grid gap-3 md:grid-cols-3">
            {installed.map((app) => (
              <div key={app.id} className="flex items-center gap-3 p-2">
                <span className="grid size-10 shrink-0 place-items-center">
                  <AppArtwork app={app} />
                </span>
                <span className="flex-1">{app.name}</span>
                <Button variant="ghost" title={`Open ${app.name} · ↵`} onClick={() => onOpenApp(app)}>
                  Open
                </Button>
              </div>
            ))}
          </div>
        </section>
      ) : null}
      {cached.length ? (
        <section className="space-y-3">
          <h2 className="text-heading">Bundled catalog</h2>
          <div className="grid gap-3 opacity-70 md:grid-cols-3">
            {cached.map((app) => (
              <StoreItem
                key={app.id}
                app={app}
                installed={false}
                onDetails={() => onNavigate({ ...location, appId: app.id })}
                appearance="compact"
              />
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
};

export const AppsPlace = (props: AppsPlaceProps) => {
  const { apps, location, onNavigate, onOpenApp, onNewApp, searchRef } = props;
  const { computer, computers, installed } = useAppsComputer(location);
  const online = useOnline();
  if (!computer)
    return <StateMessage title="No computer selected" body="Add a computer to see its apps." icon={<Monitor />} />;
  const resolvedLocation = { ...location, computerId: computer.id };
  const catalog = apps.catalog(computer.id);
  const view = appsView(location);
  const targetOffline = !online || computer.reachability !== "online";
  const detail = catalog.find((app) => app.id === location.appId);
  const changeView = (next: "mine" | "store") => onNavigate({ view: next, computerId: computer.id });
  const back = () => onNavigate({ ...resolvedLocation, appId: undefined, install: undefined });
  const openDetail = (app: StoreApp) => onNavigate({ view: "store", computerId: computer.id, appId: app.id });
  const selection = computers.map((candidate) => ({ value: candidate.id, label: candidate.name, icon: <Monitor /> }));
  return (
    <section aria-label="Matrix Store" className="flex size-full min-h-0 flex-col">
      <header className="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-5">
        <div className="flex items-center gap-5">
          <span className="text-heading whitespace-nowrap">Matrix Store</span>
          <PageTabs tabs={views} value={view} onValueChange={changeView} />
        </div>
        <Select
          label="App computer"
          hideLabel
          variant="chip"
          options={selection}
          value={computer.id}
          onValueChange={(computerId) => onNavigate({ ...location, computerId, appId: undefined, install: undefined })}
        />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        {view === "mine" ? (
          <MyApps
            key={computer.id}
            apps={apps}
            computer={computer}
            installed={installed}
            catalog={catalog}
            onOpenApp={onOpenApp}
            onDetails={openDetail}
            onStore={() => changeView("store")}
          />
        ) : detail ? (
          <AppDetail
            key={`${computer.id}:${detail.id}`}
            apps={apps}
            app={detail}
            computer={computer}
            installed={installed.find((app) => app.id === detail.id)}
            beginInstall={location.install === true}
            allowInstall={!targetOffline}
            onBack={back}
            onCloseInstall={() => {
              if (location.install) onNavigate({ ...resolvedLocation, install: undefined }, { replace: true });
            }}
            onOpenApp={onOpenApp}
          />
        ) : location.appId ? (
          <StateMessage
            title="App unavailable"
            body="This app isn’t available on the selected computer."
            icon={<AppWindow />}
            action={
              <Button onClick={back} title="Back to Store · ↵">
                Back to Store
              </Button>
            }
          />
        ) : targetOffline ? (
          <Offline
            key={computer.id}
            catalog={catalog}
            installed={computer.isThisComputer ? installed : []}
            location={resolvedLocation}
            onNavigate={onNavigate}
            onOpenApp={onOpenApp}
            onRetry={() => navigator.onLine && computer.reachability === "online"}
          />
        ) : (
          <StoreResults
            catalog={catalog}
            installed={installed}
            location={resolvedLocation}
            onNavigate={onNavigate}
            onOpenApp={onOpenApp}
            onBuild={(idea) => onNewApp(computer.id, idea)}
            {...(searchRef ? { searchRef } : {})}
          />
        )}
      </div>
    </section>
  );
};

export const appsSearchLocation = (location: AppsLocation): AppsLocation => ({
  view: "store",
  computerId: location.computerId,
  query: "",
});
