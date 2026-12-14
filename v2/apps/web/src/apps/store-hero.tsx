import type { StoreApp } from "@mos/client";
import { Button } from "@mos/ui/components/button";

import { AppArtwork } from "./app-presentation";

export const StoreHero = ({
  app,
  installed,
  onGet,
  onDetails,
}: {
  readonly app: StoreApp;
  readonly installed: boolean;
  readonly onGet: () => void;
  readonly onDetails: () => void;
}) => (
  <section
    aria-label="Featured"
    className="flex min-h-64 flex-wrap items-center gap-8 rounded-xl bg-status-done-tint px-8 py-7"
  >
    <div className="min-w-52 flex-1 space-y-3">
      <div className="flex items-center gap-2 text-small text-status-done-text">
        <span className="rounded-sm bg-brand px-1.5 text-brand-foreground">Featured</span>Made by Matrix
      </div>
      <h1 className="text-hero font-medium">{app.name}</h1>
      <p className="text-chat text-muted-foreground">{app.description}</p>
      <div className="flex gap-2 pt-1">
        <Button size="md" variant="primary" title={`${installed ? "Open" : "Get"} ${app.name} · ↵`} onClick={onGet}>
          {installed ? "Open" : "Get"}
        </Button>
        <Button size="md" variant="ghost" title="See details · ↵" onClick={onDetails}>
          See details
        </Button>
      </div>
    </div>
    <div className="grid h-50 w-75 max-w-full shrink-0 place-items-center rounded-xl bg-background">
      <span className="size-32">
        <AppArtwork app={app} />
      </span>
    </div>
  </section>
);
