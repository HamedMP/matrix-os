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
  /** The card's second line (Figma 3b.8): "Built in" or "Your app"; absent when the catalog does not say. */
  detail?: string;
}

/** Figma 3b.8 subline: Matrix's built-ins and default apps (manifest author "system") are Built in, an owner's are theirs. */
export function webAppDetail(path: string, author: string | undefined): string | undefined {
  if (path.startsWith("__")) return "Built in";
  const who = author?.trim();
  if (!who) return undefined;
  return who === "system" ? "Built in" : "Your app";
}

/** The same app list Web Desktop builds: installed apps plus the built-ins (Chat, Terminal, Files, …). */
export function useWebStudioApps(): WebStudioApp[] {
  const { data = [] } = useQuery(appsQueryOptions());
  return useMemo(() => {
    const authors = new Map<string, string | undefined>();
    const apps = buildWebDesktopIconApps(data.map((app) => {
      const path = normalizeBuiltInAppPath(app.path.replace(/^\/files\//, ""));
      authors.set(path, app.author);
      return { name: app.name, slug: app.slug, ownerPath: app.ownerPath, path, iconUrl: webShellIconUrlForApp({ ...app, path }) };
    }));
    return apps.map((app) => {
      const detail = webAppDetail(app.path, authors.get(app.path));
      return detail ? { ...app, detail } : app;
    });
  }, [data]);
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
