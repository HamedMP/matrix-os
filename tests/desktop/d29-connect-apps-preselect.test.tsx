// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// D29 host wiring on Electron Desktop. User outcome: an app that opens
// settings://integrations?connect=gmail lands on Connect Apps with Gmail
// shown; the request is cleared after. Faults caught: the routed service
// never reaching the section, the request never cleared.
const seen: Array<{ preselectService: string | null; onPreselectShown: (service: string) => void }> = [];
vi.mock("../../desktop/src/renderer/src/features/integrations/IntegrationsSettingsSection", () => ({
  default: (props: { preselectService: string | null; onPreselectShown: (service: string) => void }) => {
    seen.push(props);
    return null;
  },
}));

afterEach(() => { cleanup(); seen.length = 0; });

describe("Electron Connect Apps preselection (D29)", () => {
  it("passes the routed service to the section and clears it once shown", async () => {
    const { useUi } = await import("../../desktop/src/renderer/src/stores/ui");
    const { default: ConnectAppsSection } = await import("../../desktop/src/renderer/src/features/integrations/ConnectAppsSection");
    useUi.getState().requestSettingsConnect("gmail");
    render(<ConnectAppsSection active />);
    expect(seen.at(-1)?.preselectService).toBe("gmail");
    act(() => seen.at(-1)!.onPreselectShown("gmail"));
    expect(useUi.getState().requestedSettingsConnect).toBeNull();
  });
});
