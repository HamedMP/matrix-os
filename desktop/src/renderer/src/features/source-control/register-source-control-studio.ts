import { registerPortsStatusSegment } from "@matrix-os/ui";
import type { StudioHost } from "@matrix-os/ui/studio";
import { useConnection } from "../../stores/connection";
import { useBrowserNavigation } from "../../stores/browser-navigation";
import { useTabs } from "../../stores/tabs";

/**
 * WS-5 Studio Source control on Electron Desktop (program D22): the right-panel Changes tab (Figma 83.7) and
 * the Source control tab (3h.1), behind studio_v2_chat. Idempotent.
 */
export function registerDesktopSourceControlStudio(_host: StudioHost): void {
  // Honesty (P1, QA 3835b447f6): no Changes tab, Source control tab or ⌘K entry until a real gateway-backed git
  // port exists (fid-files-office is building it). The fixture port showed made-up files with live Commit / Push.
  // When the real port lands, register it here with registerSourceControlStudio(host, createPort, { store }).
  // Figma 17.3 Ports on the selected computer. The globe opens the Browser at the port, routed through that
  // computer (the same hand-off as the Browser preview's ⌘↵).
  registerPortsStatusSegment({
    load: (_computerId, signal) => {
      const api = useConnection.getState().api;
      if (!api) return Promise.reject(new Error("Ports unavailable"));
      return api.get("/api/studio/ports", { signal, timeoutMs: 10_000, cache: "no-store" });
    },
    computer: () => ({ id: `computer:${useConnection.getState().runtimeSlot}`, name: "Main computer" }),
    onOpenInBrowser: (url) => {
      if (useBrowserNavigation.getState().request(url) !== null) useTabs.getState().openTab({ kind: "browser", title: "Browser" });
    },
  });
}
