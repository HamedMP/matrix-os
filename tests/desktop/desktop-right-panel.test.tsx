// @vitest-environment jsdom
// Outcome: Electron's Studio right panel offers Files (3b.6), Search (3b.14) and Browser preview (3b.15), and
// Files reads only the connected Matrix computer (the platform answers for the signed-in computer).
// Faults detected: the WS-9 tabs never registered (integration lead: only Tests & CI and Agent browser were),
// a Files provider for another computer that the connected computer would answer, a new provider per render.
import { afterEach, describe, expect, it } from "vitest";
import { rightPanelTabs } from "@matrix-os/ui/studio";
import { desktopPanelComputer, registerDesktopRightPanelTabs } from "@desktop/renderer/src/features/studio/desktop-right-panel";
import { useConnection } from "@desktop/renderer/src/stores/connection";

afterEach(() => { rightPanelTabs.clear(); });

describe("Electron right panel tabs", () => {
  it("registers Files, Search and Browser preview once", () => {
    registerDesktopRightPanelTabs();
    registerDesktopRightPanelTabs();
    expect(["files", "search", "browser-preview"].map((id) => rightPanelTabs.get(id)?.label)).toEqual(["Files", "Search", "Preview"]);
  });

  it("Files reads the connected computer only, with one stable provider", () => {
    const api = { forRuntime: () => ({}) };
    useConnection.setState({ api: api as never, runtimeSlot: "staging" });
    const connected = desktopPanelComputer("computer:staging");
    expect(connected?.id).toBe("computer:staging");
    expect(desktopPanelComputer("computer:staging")).toBe(connected);
    expect(desktopPanelComputer("computer:primary")).toBeNull();
    expect(desktopPanelComputer("ssh:build")).toBeNull();
    expect(desktopPanelComputer("local")).toBeNull();
  });
});
