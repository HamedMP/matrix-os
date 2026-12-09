import type { MatrixClient } from "@matrix-os/client";
import type { ShellContext } from "./feature";
import { notify } from "./notifications";
import { useComputersStore } from "./use-computers";
import { selectActiveTab, useWorkspace } from "./workspace";

/** The context commands and actions run with. Reads stores at call time, so it is never stale. */
export function shellContext(client: MatrixClient): ShellContext {
  const workspace = useWorkspace.getState();
  return {
    client,
    computers: useComputersStore.getState().computers,
    activeTab: selectActiveTab(workspace),
    openTab: (tab) => useWorkspace.getState().openTab(tab),
    closeTab: (id) => useWorkspace.getState().closeTab(id),
    setRail: (featureId) => useWorkspace.getState().setRail(featureId),
    toggleRightPanel: (panelId) => useWorkspace.getState().toggleRightPanel(panelId),
    openPalette: () => useWorkspace.getState().setPaletteOpen(true),
    notify,
  };
}
