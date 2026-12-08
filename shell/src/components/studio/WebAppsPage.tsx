"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import { AppsLauncherGrid, type LauncherApp } from "@matrix-os/ui/studio";
import { Button } from "@matrix-os/ui";
import { appsQueryOptions } from "@/api/apps";
import { normalizeBuiltInAppPath } from "@/lib/builtin-apps";
import { webShellIconUrlForApp } from "@/lib/web-desktop-app-launch";

/** Apps as a full page (R13, Figma 3b.8): pick an app and it opens as a Studio tab (R25). */
export function WebAppsPage({ onOpen, onBack }: { onOpen: (app: LauncherApp) => void; onBack: () => void }) {
  const { data = [] } = useQuery(appsQueryOptions());
  const apps = useMemo<LauncherApp[]>(() => data.map((app) => {
    const path = normalizeBuiltInAppPath(app.path.replace(/^\/files\//, ""));
    return { name: app.name, path, iconUrl: webShellIconUrlForApp({ ...app, path }) };
  }), [data]);
  return (
    <div className="st-full-page">
      <div className="st-full-page-back">
        <Button tone="studio" variant="ghost" size="sm" onClick={onBack}><ChevronLeft aria-hidden />Back to app</Button>
      </div>
      <AppsLauncherGrid apps={apps} onOpen={onOpen} />
    </div>
  );
}
