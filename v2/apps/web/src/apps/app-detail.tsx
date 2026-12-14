import type { AppsPort, InstalledApp, StoreApp } from "@mos/client";
import type { Computer } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { Tag } from "@mos/ui/components/tag";
import { ArrowLeft, Monitor, ShieldCheck } from "lucide-react";

import { AppInstall } from "./app-install";
import { AppArtwork, integrationCopy } from "./app-presentation";

export const AppDetail = ({
  apps,
  app,
  computer,
  installed,
  beginInstall,
  allowInstall,
  onBack,
  onCloseInstall,
  onOpenApp,
}: {
  readonly apps: AppsPort;
  readonly app: StoreApp;
  readonly computer: Computer;
  readonly installed: InstalledApp | undefined;
  readonly beginInstall: boolean;
  readonly allowInstall: boolean;
  readonly onBack: () => void;
  readonly onCloseInstall: () => void;
  readonly onOpenApp: (app: InstalledApp) => void;
}) => (
  <div className="flex flex-col gap-6">
    <div>
      <Button variant="ghost" title="Back to results · ↵" onClick={onBack}>
        <ArrowLeft />
        Back to Store
      </Button>
    </div>
    <header className="flex flex-wrap items-center gap-5">
      <span className="grid size-28 shrink-0 place-items-center rounded-xl bg-status-info-tint p-5">
        <AppArtwork app={app} />
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        <h1 className="text-hero font-medium">{app.name}</h1>
        <p className="text-chat text-muted-foreground">{app.description}</p>
        <div className="flex items-center gap-2 text-small">
          <strong className="font-medium">Matrix</strong>
          <Tag>{app.category}</Tag>
        </div>
      </div>
      <div className="flex flex-col items-end gap-2">
        <AppInstall
          apps={apps}
          app={app}
          computer={computer}
          installed={installed}
          initiallyOpen={beginInstall && !installed}
          allowInstall={allowInstall}
          onClose={onCloseInstall}
          onOpenApp={onOpenApp}
        />
        <span className="flex items-center gap-1 text-caption text-muted-foreground">
          <Monitor className="size-3" />
          {computer.name}
        </span>
      </div>
    </header>
    <div className="grid gap-6 lg:grid-cols-3">
      <div className="space-y-6 lg:col-span-2">
        <section className="space-y-2">
          <h2 className="text-heading">About</h2>
          <p className="text-muted-foreground">{app.about}</p>
        </section>
        <section className="space-y-2">
          <h2 className="text-heading">Works with</h2>
          {app.integrations.length ? (
            app.integrations.map((integration) => (
              <div key={integration} className="rounded-lg border border-border p-3">
                <h3 className="font-medium">{integrationCopy[integration].name}</h3>
                <p className="mt-0.5 text-small text-muted-foreground">{integrationCopy[integration].access}</p>
              </div>
            ))
          ) : (
            <p className="rounded-lg border border-border p-3 text-muted-foreground">No integrations needed.</p>
          )}
        </section>
      </div>
      <div className="space-y-4">
        <section className="space-y-2 rounded-xl border border-border p-4">
          <h2 className="font-semibold">Where it runs</h2>
          <p className="flex items-start gap-2 text-small text-muted-foreground">
            <Monitor className="size-4 shrink-0" />
            In Matrix on {computer.name}.
          </p>
        </section>
        <section className="space-y-2 rounded-xl border border-border p-4">
          <h2 className="font-semibold">Permissions</h2>
          <p className="flex items-start gap-2 text-small text-muted-foreground">
            <ShieldCheck className="size-4 shrink-0" />
            {app.integrations.length
              ? "Review computer access before installing."
              : "No additional permissions required."}
          </p>
        </section>
      </div>
    </div>
  </div>
);
