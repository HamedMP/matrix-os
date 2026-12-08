import { beforeEach, describe, expect, it } from "vitest";
import { createElectronStorePort } from "@desktop/renderer/src/features/store/electron-store-port";
import type { ApiClient } from "@desktop/renderer/src/lib/api";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { useUi } from "@desktop/renderer/src/stores/ui";

beforeEach(() => {
  useTabs.setState(useTabs.getInitialState(), true);
  useUi.setState(useUi.getInitialState(), true);
});

// Codex r5 (r4 P1-7 still open). Fault: the Store on Electron Desktop having no way to reach this
// computer's system update from a blocked listing or update row.
describe("Electron Store system update (R-ER-4)", () => {
  it("opens Settings at System for the connected computer without touching its runtime", () => {
    const api = { forRuntime: () => { throw new Error("the runtime must not be contacted"); } } as unknown as ApiClient;
    const port = createElectronStorePort(api, "primary", "app.matrix-os.com", () => undefined);
    port.updateSystem?.();
    expect(useUi.getState().requestedSettingsSection).toBe("system");
    const tabs = useTabs.getState();
    expect(tabs.tabs.find(tab => tab.id === tabs.activeTabId)).toMatchObject({ kind: "settings" });
  });
});
