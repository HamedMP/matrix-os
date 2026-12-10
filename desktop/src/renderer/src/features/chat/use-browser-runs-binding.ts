import { useEffect } from "react";
import { browserRunsClientFor, type BrowserRunsClient, type MatrixClient } from "@matrix-os/client";
import { bindBrowserRunsClient, bindBrowserViewConnector, declareBrowserRunWindow, studioBrowserRunNavigation, type BrowserRunNavigation } from "@matrix-os/ui/browser-runs";

/**
 * Electron's browser-run routes: Studio's own. Take control opens the native Browser tab named for the run
 * (WS-3 routes the builtin `__browser__` to it; FollowedRunGate shows that run). It stays gated until this
 * binding declares the window, i.e. while a computer is connected.
 */
export const desktopBrowserRunNavigation: BrowserRunNavigation = studioBrowserRunNavigation;
import { desktopBrowserViewConnector } from "./browser-view-connector";
import { matrixClientFor } from "../../lib/matrix-client";
import { useConnection } from "../../stores/connection";

/** One adapter per Matrix client, so every mount binds the same object (dropped with the client). */
const adapters = new WeakMap<MatrixClient, BrowserRunsClient>();

function adapterFor(client: MatrixClient): BrowserRunsClient {
  let adapter = adapters.get(client);
  if (!adapter) {
    adapter = browserRunsClientFor(client);
    adapters.set(client, adapter);
  }
  return adapter;
}

/**
 * Binds agent browser use to the signed-in computer's gateway (`browser.*` operations through Electron's
 * ApiClient); each mount holds its own binding and releases only that one on unmount or sign-out.
 */
export function useBrowserRunsBinding(): void {
  const api = useConnection((state) => state.api);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  useEffect(() => {
    if (!api) return undefined;
    // The signed-in ApiClient is the selected computer's gateway; MatrixClient.call goes straight to it.
    const unbindClient = bindBrowserRunsClient(adapterFor(matrixClientFor(api)));
    // The live view socket opens on the same computer (spec 2787 browser-use, V3).
    const unbindView = bindBrowserViewConnector(desktopBrowserViewConnector(api.baseUrl, runtimeSlot));
    // With the live view bound, Browser runs can show the run's page and take the owner's input
    // (OwnerControlSurface), so Take control has a window here (section 84 declareBrowserRunWindow).
    const releaseWindow = declareBrowserRunWindow();
    return () => { releaseWindow(); unbindView(); unbindClient(); };
  }, [api, runtimeSlot]);
}
