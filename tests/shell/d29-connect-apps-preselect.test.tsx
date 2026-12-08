// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// D29 host wiring. User outcome: an app that opens
// settings://integrations?connect=outlook lands on Connect Apps with Outlook
// shown, and reopening Settings later is ordinary. Faults caught: the routed
// service never reaching the section, the request never cleared.
const seen: Array<{ preselectService: string | null; onPreselectShown: (service: string) => void }> = [];
vi.mock("../../shell/src/components/settings/sections/IntegrationsSection", () => ({
  IntegrationsSection: (props: { preselectService: string | null; onPreselectShown: (service: string) => void }) => {
    seen.push(props);
    return null;
  },
}));

afterEach(() => { cleanup(); seen.length = 0; });

describe("Web Connect Apps preselection (D29)", () => {
  it("passes the routed service to the section and clears it once shown", async () => {
    const { useSettingsLinkRequests } = await import("../../shell/src/stores/settings-link-requests");
    const { ConnectAppsSection } = await import("../../shell/src/components/settings/sections/ConnectAppsSection");
    useSettingsLinkRequests.getState().open({ section: "integrations", connect: "outlook" });
    render(<ConnectAppsSection active />);
    expect(seen.at(-1)?.preselectService).toBe("outlook");
    act(() => seen.at(-1)!.onPreselectShown("outlook"));
    expect(useSettingsLinkRequests.getState().connect).toBeNull();
    expect(seen.at(-1)?.preselectService).toBeNull();
  });
});
