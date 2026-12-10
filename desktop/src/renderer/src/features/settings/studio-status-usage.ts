import { registerUsageStatusSegment } from "@matrix-os/ui/settings";
import { registerAllowanceStatusSegment } from "@matrix-os/ui/ai-accounts";
import { createDesktopProviderSettingsTransport } from "./provider-settings-desktop-adapter";
import { useConnection } from "../../stores/connection";
import { useTabs } from "../../stores/tabs";
import { useUi } from "../../stores/ui";

let registered = false;

/** Electron Desktop · status-bar spend segment (spec 2792 LC-17), read from the selected computer. */
export function ensureDesktopUsageSegment(): void {
  if (registered) return;
  registered = true;
  registerUsageStatusSegment(
    async (signal) => {
      const api = useConnection.getState().api;
      if (!api) throw new Error("Usage unavailable");
      const timeZone = encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone);
      return api.get(`/api/ai-usage/summary?timeZone=${timeZone}`, { signal, timeoutMs: 10_000, cache: "no-store" });
    },
    () => {
      useUi.getState().requestSettingsSection("usage");
      useTabs.getState().openTab({ kind: "settings", title: "Settings" });
    },
  );
  // Subscription windows (Claude, Codex…) on the selected computer; opens Agents & providers.
  registerAllowanceStatusSegment(
    (signal) => {
      const api = useConnection.getState().api;
      if (!api) return Promise.reject(new Error("Usage unavailable"));
      return createDesktopProviderSettingsTransport(api).getSnapshot(signal);
    },
    () => {
      useUi.getState().requestSettingsSection("agents-providers");
      useTabs.getState().openTab({ kind: "settings", title: "Settings" });
    },
  );
}
