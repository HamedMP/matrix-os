import { useMemo } from "react";
import { MATRIX_STORE_BUILTIN_PATH, recentAppsPaneList, type AppsPaneList, type AppsPaneSource } from "@matrix-os/ui/store";
import { appIconUrl, useAppsQuery } from "../apps/apps.api";
import { openChatIndex } from "../mission-control/navigation-roots";
import { useConnection } from "../../stores/connection";
import { useTabs } from "../../stores/tabs";
import { withoutLegacyGallery } from "./store-desktop-app";

/** The Apps pane's list on Electron: the same apps query the Studio launcher uses, without App Gallery. */
function useElectronApps(): AppsPaneList {
  const query = useAppsQuery();
  const platformHost = useConnection(state => state.platformHost);
  const runtimeSlot = useConnection(state => state.runtimeSlot);
  if (query.isError) return { status: "error", retry: () => { void query.refetch(); } };
  if (!query.data) return { status: "loading" };
  return {
    status: "ready",
    // The pane exists only with the Store flag on, so App Gallery is always replaced by the Store row.
    items: withoutLegacyGallery(query.data, true).map(app => ({
      id: app.slug,
      name: app.name,
      path: app.path ?? `apps/${app.slug}`,
      iconUrl: appIconUrl(platformHost, app, runtimeSlot) ?? "",
      ...(app.builtIn ? { builtIn: true } : {}),
    })),
  };
}

/** Recently used on Electron: the open app tabs, the active one first, then the newest. */
function useElectronRecent(): AppsPaneList {
  const apps = useElectronApps();
  const tabs = useTabs(state => state.tabs);
  const activeTabId = useTabs(state => state.activeTabId);
  const openSlugs = useMemo(() => {
    const appTabs = tabs.filter(tab => tab.kind === "app");
    const active = appTabs.find(tab => tab.id === activeTabId);
    return [...(active ? [active] : []), ...appTabs.filter(tab => tab !== active).reverse()].map(tab => tab.slug ?? "");
  }, [tabs, activeTabId]);
  return useMemo(() => recentAppsPaneList(apps, openSlugs, "id"), [apps, openSlugs]);
}

/** The Store row is selected while the active Studio tab is the Matrix Store. */
function useElectronStoreOpen(): boolean {
  return useTabs(state => {
    const active = state.tabs.find(tab => tab.id === state.activeTabId);
    return active?.studioRef?.kind === "builtin" && active.studioRef.path === MATRIX_STORE_BUILTIN_PATH;
  });
}

export const electronAppsPaneSource: AppsPaneSource = {
  useApps: useElectronApps,
  useStoreOpen: useElectronStoreOpen,
  useRecent: useElectronRecent,
  openApp: app => useTabs.getState().openTab({ kind: "app", slug: app.id, title: app.name }),
  newApp: () => openChatIndex(),
};
