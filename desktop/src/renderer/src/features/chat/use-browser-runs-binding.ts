import { useEffect } from "react";
import { browserRunsClientFor } from "@matrix-os/client";
import { bindBrowserRunsClient } from "@matrix-os/ui/browser-runs";
import { matrixClientFor } from "../../lib/matrix-client";
import { useConnection } from "../../stores/connection";

/**
 * Binds agent browser use to the signed-in computer's gateway (`browser.*` operations through Electron's
 * ApiClient); unbinds on sign-out or a computer switch.
 */
export function useBrowserRunsBinding(): void {
  const api = useConnection((state) => state.api);
  useEffect(() => {
    if (!api) return undefined;
    // The signed-in ApiClient is the selected computer's gateway; MatrixClient.call goes straight to it.
    return bindBrowserRunsClient(browserRunsClientFor(matrixClientFor(api)));
  }, [api]);
}
