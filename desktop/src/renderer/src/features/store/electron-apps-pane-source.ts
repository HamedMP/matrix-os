import type { AppsPaneList, AppsPaneSource } from "@matrix-os/ui/store";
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
    })),
  };
}

export const electronAppsPaneSource: AppsPaneSource = {
  useApps: useElectronApps,
  openApp: app => useTabs.getState().openTab({ kind: "app", slug: app.id, title: app.name }),
  newApp: () => openChatIndex(),
};
