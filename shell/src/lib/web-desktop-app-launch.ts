import { useWebStudioShell } from "@/stores/studio/studio-shell";
import { useWindowManager, type AppEntry } from "@/hooks/useWindowManager";
import { useDesktopMode, type DesktopMode } from "@/stores/desktop-mode";
import { getGatewayUrl, gatewayAssetUrl } from "@/lib/gateway";
import { iconUrlForSlug } from "@/lib/app-launch";
import {
  DEFAULT_OS_VIEW_DESKTOP_APP_PATHS,
  osViewIconUrlForApp,
  OS_VIEW_DESTINATION_PATHS,
  OS_VIEW_LABELS,
  isOsViewDestinationPath as isContractOsViewDestinationPath,
  OS_VIEW_MODES,
  remoteBrowserSurfaceForPath,
  REMOTE_BROWSER_PATHS,
} from "@matrix-os/contracts";

/** Enter Web Desktop from Canvas, then toggle its temporary window visibility. */
export function showWebDesktop(): void {
  const mode = useDesktopMode.getState();
  const enteringDesktop = mode.mode !== "desktop";
  if (enteringDesktop) mode.setMode("desktop");
  useWindowManager.getState().toggleShowDesktop({ revealOnly: enteringDesktop });
}

/** Canonical window-manager opening reveals the destination in one state change. */
export function openWebAppBridgeWindow(name: string, path: string, openWindow: (name: string, path: string) => void): void {
  openWindow(name, path);
}

export type WebDesktopBuiltInLaunch =
  | { kind: "external"; url: string }
  | { kind: "external-code" }
  | { kind: "os-view"; mode: DesktopMode }
  | { kind: "app"; name: string; path: string };

/** Desktop, Canvas or Studio launcher destinations (never opened as windows). */
export function isOsViewDestinationPath(path: string): boolean {
  return isContractOsViewDestinationPath(path) || path === STUDIO_DESTINATION_PATH;
}

export function resolveWebDesktopBuiltInLaunch(path: string): WebDesktopBuiltInLaunch | null {
  const browserSurface = remoteBrowserSurfaceForPath(path);
  if (browserSurface) {
    return { kind: "app", name: browserSurface === "browser" ? "Browser" : "Cloud desktop", path: REMOTE_BROWSER_PATHS[browserSurface] };
  }
  if (path === "__vscode__") {
    return { kind: "external-code" };
  }
  if (path === "__editor__") {
    return { kind: "app", name: "Files", path: "__file-browser__" };
  }
  if (path === OS_VIEW_DESTINATION_PATHS.canvas) {
    return { kind: "os-view", mode: "canvas" };
  }
  if (path === OS_VIEW_DESTINATION_PATHS.desktop) {
    return { kind: "os-view", mode: "desktop" };
  }
  if (path === STUDIO_DESTINATION_PATH) {
    // Studio is not an OsViewMode: switch it on in its own store and keep Desktop's mode unchanged.
    useWebStudioShell.getState().setView("studio");
    return { kind: "os-view", mode: useDesktopMode.getState().mode };
  }
  return null;
}

function findCanonicalApp(apps: readonly AppEntry[], paths: readonly string[]): AppEntry | undefined {
  return apps.find((app) => paths.includes(app.path));
}

function namedDesktopApp(app: AppEntry | undefined, fallback: AppEntry): AppEntry {
  return app ? { ...app, name: fallback.name, path: fallback.path } : fallback;
}

export function buildWebDesktopIconApps(apps: readonly AppEntry[]): AppEntry[] {
  const chat = findCanonicalApp(apps, ["__chat__"]);
  const browserPaths = ["__browser__", "apps/browser/index.html", "apps/browser/dist/index.html"];
  const notesPaths = ["apps/notes/index.html", "apps/notes/dist/index.html"];
  const whiteboardPaths = ["apps/whiteboard/index.html", "apps/whiteboard/dist/index.html"];
  const firstClass: AppEntry[] = [
    chat ? { ...chat, name: "Chat" } : { name: "Chat", path: "__chat__" },
    findCanonicalApp(apps, ["__terminal__"]) ?? { name: "Terminal", path: "__terminal__" },
    findCanonicalApp(apps, ["__file-browser__"]) ?? { name: "Files", path: "__file-browser__" },
    { name: "Editor", path: "__editor__" },
    { name: "VS Code", path: "__vscode__", iconUrl: "/vscode.png" },
    { name: "Settings", path: "__settings__" },
    { name: "Connect Apps", path: "__plugins__" },
    namedDesktopApp(findCanonicalApp(apps, browserPaths), { name: "Browser", path: "__browser__" }),
    { name: "Cloud desktop", path: REMOTE_BROWSER_PATHS.desktop },
    namedDesktopApp(findCanonicalApp(apps, notesPaths), { name: "Notes", path: "apps/notes/index.html" }),
    namedDesktopApp(findCanonicalApp(apps, whiteboardPaths), { name: "Whiteboard", path: "apps/whiteboard/index.html" }),
  ];
  const firstClassPaths = new Set([
    ...DEFAULT_OS_VIEW_DESKTOP_APP_PATHS,
    REMOTE_BROWSER_PATHS.desktop,
    ...browserPaths,
    ...notesPaths,
    ...whiteboardPaths,
  ]);
  return [...firstClass.map(app => ({ ...app, iconUrl: webShellIconUrlForApp(app) })), ...apps.filter((app) => !firstClassPaths.has(app.path))];
}

/** Launcher path for Studio, the third OS view (spec 2781 R14). Never opened as a window. */
export const STUDIO_DESTINATION_PATH = "__studio__";

/** Set by the Studio view host once studio_v2 + studio_v2_shell resolve; subscribed through the store. */
export function setWebStudioAvailable(available: boolean): void {
  useWebStudioShell.getState().setAvailable(available);
}

export function buildWebDesktopLauncherApps(
  apps: readonly AppEntry[],
  currentMode: DesktopMode = "desktop",
  studioAvailable = false,
): AppEntry[] {
  const destinations: AppEntry[] = OS_VIEW_MODES.filter((mode) => mode !== currentMode).map((mode) => ({
    name: `Web ${OS_VIEW_LABELS[mode]}`,
    path: OS_VIEW_DESTINATION_PATHS[mode],
    iconUrl: gatewayAssetUrl(`/system-app-icons/v3/${mode}.png`),
  }));
  const studio: AppEntry[] = studioAvailable ? [{ name: "Studio", path: STUDIO_DESTINATION_PATH, iconUrl: iconUrlForSlug("terminal") }] : [];
  return [...destinations, ...studio, ...buildWebDesktopIconApps(apps)];
}


/** Owner selections win; shell destinations use the same artwork in every web presentation. */
export function webShellIconUrlForApp(app: { path: string; iconUrl?: string; icon?: string; slug?: string }): string | undefined {
  if (app.iconUrl) return app.iconUrl;
  if (app.path === OS_VIEW_DESTINATION_PATHS.canvas || app.path === OS_VIEW_DESTINATION_PATHS.desktop) {
    const mode = app.path === OS_VIEW_DESTINATION_PATHS.canvas ? "canvas" : "desktop";
    return gatewayAssetUrl(`/system-app-icons/v3/${mode}.png`);
  }
  return osViewIconUrlForApp(app, getGatewayUrl()) ?? iconUrlForSlug(app.icon ?? app.slug);
}

export function webGalleryLauncherIconUrl(apps: readonly { path: string; iconUrl?: string }[] = []): string {
  const gallery = apps.filter(app => app.path === "matrix-app:app-gallery" || /^apps\/app-gallery\/(?:dist\/)?index\.html$/.test(app.path));
  return gallery.length === 1 && gallery[0]?.iconUrl ? gallery[0].iconUrl : gatewayAssetUrl("/icons/v3-app-gallery.png")!;
}
