import { isStudioBuiltinPath, STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import { BRAIN_BUILTIN_PATH } from "@matrix-os/ui/brain-studio";
import { resolveTabSurface, tabSurfaces } from "@matrix-os/ui/studio";
import { useConnection } from "../../stores/connection";
import { useTabs, type Tab } from "../../stores/tabs";

/**
 * Saves and restores registered Studio surfaces (`__brain__`, `__team__`, …) in the Desktop/Canvas window
 * layout (#4137). Params and instance are dropped on save: a surface that needs them encodes them in its path.
 */
// swarm-stub: registerNativeTabPathAdapter from WS-9 (b6a9a3c3c0). The one registration line,
// `registerNativeTabPathAdapter(studioNativeTabPathAdapter)`, lands after WS-9's layer is on main.
export const studioNativeTabPathAdapter = {
  pathFor(tab: Pick<Tab, "kind" | "studioRef">): string | null {
    return tab.kind === "studio" && tab.studioRef?.kind === "builtin" ? tab.studioRef.path : null;
  },
  open(path: string): boolean {
    if (!isStudioBuiltinPath(path)) return false;
    // Brain's tab follows the verified selection, just like the rail and capture commands.
    const computerId = path === BRAIN_BUILTIN_PATH
      ? STUDIO_LOCAL_COMPUTER_ID
      : `computer:${useConnection.getState().runtimeSlot ?? "primary"}`;
    const ref = { kind: "builtin" as const, computerId, path };
    const surface = resolveTabSurface(ref, tabSurfaces.list());
    if (!surface) return false;
    useTabs.getState().openTab({ kind: "studio", title: surface.title ?? path.replaceAll("_", ""), studioRef: ref });
    return true;
  },
};
