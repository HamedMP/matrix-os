// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { routeAppBridgeLaunch } from "../../shell/src/lib/builtin-apps";
import { useSettingsLinkRequests } from "../../shell/src/stores/settings-link-requests";

// D29 on Web Desktop and Web Canvas: an app's openApp("…", "settings://integrations?connect=…")
// asks the shell to open Settings › Connect Apps with that service; nothing else under settings:// does anything.
describe("D29 Settings deep links through the Web app-bridge launch router", () => {
  beforeEach(() => useSettingsLinkRequests.setState({ request: null }));

  it("requests Settings › Connect Apps with the service and opens no window", () => {
    const openWindow = vi.fn();
    routeAppBridgeLaunch("Connect Outlook", "settings://integrations?connect=outlook", openWindow);
    expect(useSettingsLinkRequests.getState().request).toMatchObject({ section: "integrations", connect: "outlook" });
    expect(openWindow).not.toHaveBeenCalled();
  });

  it("refuses every other settings:// path without opening anything", () => {
    const openWindow = vi.fn();
    for (const path of ["settings://billing", "settings://integrations?connect=slack", "settings://integrations?connect=gmail&next=1"]) {
      routeAppBridgeLaunch("x", path, openWindow);
    }
    expect(useSettingsLinkRequests.getState().request).toBeNull();
    expect(openWindow).not.toHaveBeenCalled();
  });

  it("hands each request to the shell once", () => {
    routeAppBridgeLaunch("Connect Gmail", "settings://integrations?connect=gmail", vi.fn());
    const request = useSettingsLinkRequests.getState().request!;
    useSettingsLinkRequests.getState().consume(request.id);
    expect(useSettingsLinkRequests.getState().request).toBeNull();
  });
});
