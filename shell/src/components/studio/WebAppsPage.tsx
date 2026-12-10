"use client";

import { useQuery } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import { AppsLauncherGrid, type LauncherApp } from "@matrix-os/ui/studio";
import { Button } from "@matrix-os/ui";
import { appsQueryOptions } from "@/api/apps";
import { useWebStudioApps } from "./use-web-studio-apps";

/**
 * The Apps launcher (R13, Figma 3b.8): pick an app and it opens as a Studio tab (R25). Lists the same
 * apps as the palette and Web Desktop, built-ins included; a failed catalog request says so and offers a
 * retry instead of claiming there are no apps. In Web Studio it is the Apps tab's body (no `onBack`); a host that
 * shows it as a page passes `onBack` for the "Back to app" bar.
 */
export function WebAppsPage({ onOpen, onBack, onBuild }: { onOpen: (app: LauncherApp) => void; onBack?: () => void; onBuild?: () => void }) {
  const catalog = useQuery(appsQueryOptions());
  // Figma 3b.8: a built-in (`__name__`) says "Built in". The catalog cannot yet tell Matrix's default apps from
  // ones the owner built, so other cards carry no second line rather than a wrong one.
  const apps = useWebStudioApps().map((app) => (app.path.startsWith("__") ? { ...app, detail: "Built in" } : app));
  return (
    <div className="st-full-page">
      {onBack ? (
        <div className="st-full-page-back">
          <Button tone="studio" variant="ghost" size="sm" onClick={onBack}><ChevronLeft aria-hidden />Back to app</Button>
        </div>
      ) : null}
      {catalog.isError ? (
        <div className="st-notice" role="alert">
          <span>Installed apps couldn&apos;t load. Built-in apps are still here.</span>
          <Button tone="studio" variant="outline" size="sm" onClick={() => { void catalog.refetch(); }}>Try again</Button>
        </div>
      ) : null}
      <AppsLauncherGrid apps={apps} onOpen={onOpen} onBuild={onBuild} />
    </div>
  );
}
