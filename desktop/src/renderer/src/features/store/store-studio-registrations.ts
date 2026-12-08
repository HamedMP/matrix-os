import { registerTabSurface, tabSurfaces } from "@matrix-os/ui/studio";
import ElectronStoreHost from "./ElectronStoreHost";

/** WS-8 Studio registrations on Electron Desktop: the Matrix Store as a Studio tab (R-UI-1). */
if (!tabSurfaces.get("matrix-store")) {
  registerTabSurface({ id: "matrix-store", kind: "builtin", path: "__matrix-store__", flag: "studio_v2_store", component: ElectronStoreHost });
}
