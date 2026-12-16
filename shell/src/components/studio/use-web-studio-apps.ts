"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { appsQueryOptions } from "@/api/apps";
import { useWindowManager } from "@/hooks/useWindowManager";
import { normalizeBuiltInAppPath } from "@/lib/builtin-apps";
import { getCodeEditorUrl } from "@/lib/feature-flags";
import { buildWebDesktopIconApps, resolveWebDesktopBuiltInLaunch, STUDIO_DESTINATION_PATH, webShellIconUrlForApp } from "@/lib/web-desktop-app-launch";
import { useWebStudioShell } from "@/stores/studio/studio-shell";

export interface WebStudioApp {
  name: string;
  path: string;
  iconUrl?: string;
}

/** The same app list Web Desktop builds: installed apps plus the built-ins (Chat, Terminal, Files, …). */
export function useWebStudioApps(): WebStudioApp[] {
  const { data = [] } = useQuery(appsQueryOptions());
  return useMemo(() => buildWebDesktopIconApps(data.map((app) => {
    const path = normalizeBuiltInAppPath(app.path.replace(/^\/files\//, ""));
    return { name: app.name, slug: app.slug, ownerPath: app.ownerPath, path, iconUrl: webShellIconUrlForApp({ ...app, path }) };
  })), [data]);
}

/**
 * Opens an app the way Web Desktop's `openAppOrFocus` does, with Studio's targets: Settings and Connect
 * Apps open the Settings overlay, VS Code and remote links open outside, Desktop/Canvas leave Studio,
 * everything else focuses its tab or opens one.
 */
export function openWebStudioApp(path: string, name: string | undefined, { openSettings, open }: {
  openSettings: (section?: "integrations") => void;
  open: (name: string, path: string) => void;
}): void {
  if (path === STUDIO_DESTINATION_PATH) return;
  if (path === "__settings__" || path === "__plugins__") {
    if (path === "__plugins__") openSettings("integrations");
    else openSettings();
    return;
  }
  const launch = resolveWebDesktopBuiltInLaunch(path);
  if (launch?.kind === "external") {
    window.open(launch.url, "_blank", "noopener,noreferrer");
    return;
  }
  if (launch?.kind === "external-code") {
    window.open(getCodeEditorUrl(), "_blank", "noopener,noreferrer");
    return;
  }
  if (launch?.kind === "os-view") {
    useWebStudioShell.getState().setView(launch.mode);
    return;
  }
  const target = launch?.kind === "app" ? launch : { name: name ?? "App", path };
  // A setup (ephemeral) or shared Terminal is never "the" Terminal: focusing it would send typing to the wrong session.
  const existing = useWindowManager.getState().windows.find((win) => win.path === target.path
    && (target.path !== "__terminal__" || (win.terminalPersistence !== "ephemeral" && !win.sharedTerminalScopeId)));
  if (existing) useWindowManager.getState().restoreAndFocusWindow(existing.id);
  else open(target.name, target.path);
}
