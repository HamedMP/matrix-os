import type { OsViewAppState, OsViewMode, OsViewStatePatch, OsViewWindowGeometry } from "@matrix-os/contracts";
import type { MatrixApp } from "../apps/apps.api";
import type { DesktopSurface } from "../../stores/desktop-surfaces";
import type { Tab } from "../../stores/tabs";
import { FIXED_DESKTOP_APPS } from "./desktop-apps";
import { nativeBrowserProduct } from "../../../../shared/browser-products";

/**
 * Maps tab kinds this file does not know (such as Studio's registered surfaces,
 * `{ kind: "studio", studioRef: { kind: "builtin", path } }`) to an os-view
 * path on save, and opens them again from that path on restore (#4137), so
 * their window position, size and minimized state survive a reload.
 */
export interface NativeTabPathAdapter {
  /** The saved path for a tab this adapter owns, else null. */
  pathFor(tab: Tab): string | null;
  /** Reopens the tab for a saved path and reports whether it opened. */
  open(path: string): boolean;
  /** False defers this saved path. Undefined means this adapter does not gate the path. */
  restoreAvailable?(path: string): boolean | undefined;
}

const MAX_TAB_PATH_ADAPTERS = 16;
const tabPathAdapters: NativeTabPathAdapter[] = [];

/** Registers an adapter (at most 16); returns its unregister function. */
export function registerNativeTabPathAdapter(adapter: NativeTabPathAdapter): () => void {
  if (tabPathAdapters.length >= MAX_TAB_PATH_ADAPTERS) throw new Error("Too many tab path adapters");
  tabPathAdapters.push(adapter);
  return () => {
    const index = tabPathAdapters.indexOf(adapter);
    if (index >= 0) tabPathAdapters.splice(index, 1);
  };
}

export function nativeTabRestoreAvailable(path: string): boolean | undefined {
  for (const adapter of tabPathAdapters) {
    const available = adapter.restoreAvailable?.(path);
    if (available !== undefined) return available;
  }
  return undefined;
}

/** Opens a saved path through the registered adapters; false when none owns it. */
export function openNativeTabFromOsViewPath(path: string): boolean {
  return tabPathAdapters.some((adapter) => adapter.restoreAvailable?.(path) !== false && adapter.open(path));
}

export function nativeTabOsViewPath(tab: Tab, installedApps: readonly MatrixApp[]): string | null {
  // The legacy document stores a terminal address alone. An exact Studio viewer
  // has to be opened again from its verified row after a cold start.
  if (tab.studioTerminalBirth) return null;
  for (const adapter of tabPathAdapters) {
    const path = adapter.pathFor(tab);
    if (path) return path;
  }
  if (tab.kind === "terminal" && tab.sessionName) return `__terminal__:${tab.sessionName}`;
  if (tab.kind === "app" && tab.slug) {
    const product = nativeBrowserProduct(tab.appIdentity ?? "", tab.slug);
    if (product) return product.path;
    return installedApps.find((app) => app.slug === tab.slug)?.path
      ?? FIXED_DESKTOP_APPS.find((app) => app.slug === tab.slug)?.path
      ?? null;
  }
  // Generic embedded browser tabs retain their own local tab history; their
  // URLs must not restore as the distinct VPS Chrome destination.
  if (tab.kind === "browser") return null;
  if (tab.kind === "settings" && (tab.title === "Plugins" || tab.title === "Connect Apps")) return "__plugins__";
  return FIXED_DESKTOP_APPS.find((app) => app.kind === tab.kind)?.path
    ?? (tab.kind === "terminal" ? "__terminal__" : null);
}

function appState(surface: DesktopSurface): "open" | "minimized" | "closed" {
  if (surface.mode === "closed") return "closed";
  if (surface.mode === "minimized") return "minimized";
  return "open";
}

export function nativeOsViewPatch(input: {
  tabs: readonly Tab[];
  surfaces: Readonly<Record<string, DesktopSurface>>;
  installedApps: readonly MatrixApp[];
  mode: OsViewMode;
  canonicalGeometry: Readonly<Record<string, Omit<OsViewWindowGeometry, "path">>>;
  deferredApps?: readonly OsViewAppState[];
  canvasTransform?: { panX: number; panY: number; zoom: number };
}): OsViewStatePatch {
  const entries = input.tabs.flatMap((tab) => {
    const surface = input.surfaces[tab.id];
    const path = nativeTabOsViewPath(tab, input.installedApps);
    if (!surface || !path) return [];
    const bounds = input.canonicalGeometry[path] ?? surface.bounds;
    return [{
      app: { path, title: tab.title, state: appState(surface) },
      geometry: { path, ...bounds },
    }];
  });
  const apps = entries.map((entry) => entry.app);
  const windows = entries.map((entry) => entry.geometry);
  for (const app of input.deferredApps ?? []) {
    if (apps.length >= 512) break;
    apps.push(app);
    const geometry = input.canonicalGeometry[app.path];
    if (geometry) windows.push({ path: app.path, ...geometry });
  }
  return {
    apps,
    ...(input.mode === "canvas"
      ? {
          canvas: {
            windows,
            ...(input.canvasTransform ? { transform: input.canvasTransform } : {}),
          },
        }
      : { desktop: { windows } }),
  };
}
