import { createFixtureSourceControlPort, registerPortsStatusSegment, registerSourceControlStudio } from "@matrix-os/ui";
import type { StudioHost } from "@matrix-os/ui/studio";
import { desktopAgentsInbox } from "../agents/shared";
import { useConnection } from "../../stores/connection";
import { useBrowserNavigation } from "../../stores/browser-navigation";
import { useTabs } from "../../stores/tabs";

/**
 * WS-5 Studio Source control on Electron Desktop (program D22): the right-panel Changes tab (Figma 83.7) and
 * the Source control tab (3h.1), behind studio_v2_chat. Idempotent.
 */
export function registerDesktopSourceControlStudio(host: StudioHost): void {
  // swarm-stub: source-control backend (WS-5, D22) — wire to gateway git routes after the skeleton
  // 3h.4: diff-line comments are batched to this computer's live agents through the Agents inbox.
  registerSourceControlStudio(host, () => createFixtureSourceControlPort(), { store: () => desktopAgentsInbox.store() });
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
