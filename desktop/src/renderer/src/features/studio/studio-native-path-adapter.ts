import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import { BRAIN_BUILTIN_PATH } from "@matrix-os/ui/brain-studio";
import { resolveTabSurface, tabSurfaces } from "@matrix-os/ui/studio";
import { useTabs, type Tab } from "../../stores/tabs";

/** Saves and restores the personal Brain tab through the native layout adapter. */
export const studioNativeTabPathAdapter = {
  pathFor(tab: Pick<Tab, "kind" | "studioRef">): string | null {
    return tab.kind === "studio" && tab.studioRef?.kind === "builtin" && tab.studioRef.path === BRAIN_BUILTIN_PATH
      ? BRAIN_BUILTIN_PATH : null;
  },
  open(path: string): boolean {
    if (path !== BRAIN_BUILTIN_PATH) return false;
    // Brain's tab follows the verified selection, just like the rail and capture commands.
    const ref = { kind: "builtin" as const, computerId: STUDIO_LOCAL_COMPUTER_ID, path };
    const surface = resolveTabSurface(ref, tabSurfaces.list());
    if (!surface) return false;
    useTabs.getState().openTab({ kind: "studio", title: surface.title ?? path.replaceAll("_", ""), studioRef: ref });
    return true;
  },
};
