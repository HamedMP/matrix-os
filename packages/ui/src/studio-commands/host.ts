import type { MatrixClient } from "@matrix-os/client";
import type { ViewList } from "@matrix-os/contracts/view-registry";
import type { ApiCommandHost } from "./api-commands";

/** What a Studio host (WS-3) already does: Settings navigation, the view switcher, opening a view. */
export interface StudioNavigation {
  openSettings(sectionId: string): void;
  openViewPicker(): void;
  launchView(viewId: string): void;
}

/** All a Studio host (WS-3 StudioHost) needs to give: Settings navigation. */
export interface StudioSettingsHost { openSettings(pageId: string): void }

/**
 * Navigation until WS-3 mounts the ViewPicker in Studio: the picker opens
 * Settings → Views & plugins; Desktop and Canvas switch the presentation;
 * Studio stays; an installed view opens Views & plugins (its sandboxed host
 * lands with B5).
 */
export function createStudioNavigation(host: StudioSettingsHost, setPresentation: (mode: "desktop" | "canvas") => void): StudioNavigation {
  return {
    openSettings: (sectionId) => host.openSettings(sectionId),
    openViewPicker: () => host.openSettings("views-plugins"),
    launchView: (viewId) => {
      if (viewId === "desktop" || viewId === "canvas") setPresentation(viewId);
      else if (viewId !== "studio") host.openSettings("views-plugins");
    },
  };
}

const VIEW_LIST_TTL_MS = 30_000;

/**
 * The shared part of a WS-2 command host: a short-lived views.list cache
 * (refreshed in the background, so ⌘K never waits on the network), MCP
 * calls, and notices through the host's toaster.
 */
export function createApiCommandHost(options: {
  navigation: StudioNavigation;
  client: () => MatrixClient | null;
  notify: (message: string) => void;
  now?: () => number;
}): ApiCommandHost {
  const now = options.now ?? Date.now;
  let cached: ViewList | null = null;
  let fetchedAt = Number.NEGATIVE_INFINITY;
  let loading = false;
  const refresh = () => {
    const client = options.client();
    if (!client || loading || now() - fetchedAt < VIEW_LIST_TTL_MS) return;
    loading = true;
    client.views.list({}).then(
      (list) => { cached = list; fetchedAt = now(); },
      (error: unknown) => console.warn("[ws2-commands] views.list failed", error instanceof Error ? error.name : "UnknownError"),
    ).finally(() => { loading = false; });
  };
  refresh();
  const requireClient = () => {
    const client = options.client();
    if (!client) throw new Error("offline");
    return client;
  };
  return {
    openSettings: (sectionId) => options.navigation.openSettings(sectionId),
    openViewPicker: () => options.navigation.openViewPicker(),
    launchView: (viewId) => options.navigation.launchView(viewId),
    viewList: () => { refresh(); return cached; },
    listMcpServers: async () => requireClient().mcp.servers.list({}),
    retryMcpServer: async (serverId) => requireClient().mcp.servers.retry({ serverId }),
    notify: options.notify,
  };
}
