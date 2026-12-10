import type { StudioTabRef } from "@matrix-os/contracts/studio";
import { parseStudioSharedPath, studioSharedPath } from "@matrix-os/ui/studio";
import { openDesktopSharedTab } from "./desktop-studio-host";

/**
 * Spec 2789 §19 (ENG-767): saves and restores shared-item tabs (`{ kind: "shared" }`) in the Desktop/Canvas window
 * layout (#4137). The saved path encodes the full ref (`__shared__:kind=…&scope=…`); restore re-parses it with
 * StudioTabRefSchema and skips anything that does not parse. The restored tab re-authorizes on mount, like any other.
 */
export const studioSharedNativeTabPathAdapter = {
  pathFor(tab: { kind: string; studioRef?: StudioTabRef }): string | null {
    return tab.kind === "studio" && tab.studioRef?.kind === "shared" ? studioSharedPath(tab.studioRef) : null;
  },
  open(path: string): boolean {
    const ref = parseStudioSharedPath(path);
    if (!ref) return false;
    openDesktopSharedTab(ref, "Shared item");
    return true;
  },
};
