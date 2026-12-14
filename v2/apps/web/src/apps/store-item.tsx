import type { StoreApp } from "@mos/client";
import { Button } from "@mos/ui/components/button";

import { AppArtwork, integrationCopy } from "./app-presentation";

export const StoreItem = ({
  app,
  installed,
  onDetails,
  onGet,
  appearance,
}: {
  readonly app: StoreApp;
  readonly installed: boolean;
  readonly onDetails: () => void;
  readonly onGet?: () => void;
  readonly appearance: "result" | "card" | "compact";
}) => (
  <article
    className={
      appearance === "card"
        ? "space-y-2 rounded-xl border border-border p-2"
        : appearance === "result"
          ? "flex min-h-25 items-center gap-4 rounded-lg border border-border p-4"
          : "flex min-h-17 items-center gap-3 p-2"
    }
  >
    <div
      className={
        appearance === "card"
          ? "grid h-32 place-items-center rounded-lg bg-status-info-tint"
          : "grid shrink-0 place-items-center"
      }
    >
      <span className={appearance === "card" ? "size-16" : "size-11"}>
        <AppArtwork app={app} />
      </span>
    </div>
    <div className="flex min-w-0 flex-1 items-start gap-2">
      <div className="min-w-0 flex-1">
        <h3>
          <Button variant="ghost" title={`${app.name} details · ↵`} onClick={onDetails}>
            {app.name}
          </Button>
        </h3>
        <p className="text-small text-muted-foreground">{app.description}</p>
        {appearance === "result" && app.integrations.length ? (
          <div className="mt-1 flex flex-wrap gap-1">
            {app.integrations.map((integration) => (
              <span
                key={integration}
                className="rounded-sm border border-border px-1.5 py-0.5 text-caption text-status-done-text"
              >
                {integrationCopy[integration].name} available
              </span>
            ))}
          </div>
        ) : null}
      </div>
      {onGet ? (
        <Button variant="secondary" title={`${installed ? "Open" : "Get"} ${app.name} · ↵`} onClick={onGet}>
          {installed ? "Open" : "Get"}
        </Button>
      ) : (
        <span className="pt-1 text-caption text-muted-foreground">Get when online</span>
      )}
    </div>
  </article>
);
