// @vitest-environment jsdom
// Outcome: Web Studio's right panel offers Files (3b.6), Search (3b.14) and Browser preview (3b.15) on the
// computer this page is served by.
// Faults detected: the WS-9 tabs never registered on Web (integration lead: only Tests & CI and Agent browser
// were), a Files provider handed to a This Mac or SSH id that the Web gateway cannot serve.
import { afterEach, describe, expect, it } from "vitest";
import { rightPanelTabs } from "@matrix-os/ui/studio";
import { registerWebRightPanelTabs, webPanelComputer } from "../../shell/src/components/studio/web-right-panel";

afterEach(() => { rightPanelTabs.clear(); });

describe("Web right panel tabs", () => {
  it("registers Files, Search and Browser preview once", () => {
    registerWebRightPanelTabs();
    registerWebRightPanelTabs();
    expect(["files", "search", "browser-preview"].map((id) => rightPanelTabs.get(id)?.label)).toEqual(["Files", "Search", "Preview"]);
  });

  it("Files reads this page's Matrix computer through its gateway, never a This Mac or SSH id", () => {
    const computer = webPanelComputer("computer:staging");
    expect(computer?.id).toBe("computer:staging");
    expect(webPanelComputer("computer:staging")).toBe(computer);
    expect(webPanelComputer("local")).toBeNull();
    expect(webPanelComputer("ssh:build")).toBeNull();
  });
});
