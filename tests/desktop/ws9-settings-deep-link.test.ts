import { describe, expect, it, vi } from "vitest";
import { NativeAppBridge } from "@desktop/main/embeds/native-app-bridge";
import { NativeAppOpenRequestSchema } from "@desktop/shared/native-app-open";

// D29 on Electron: an app's openApp("…", "settings://integrations?connect=gmail") opens Settings › Connect Apps
// with that service, and nothing else under settings:// gets through.
const sender = { id: 1, url: "https://gateway.test/apps/gallery/" };

function fixture() {
  const resolveApp = vi.fn(async () => ({ slug: "planner", name: "Planner", appIdentity: "planner" }));
  const openApp = vi.fn();
  const openSettings = vi.fn();
  const bridge = new NativeAppBridge({
    authGeneration: () => 1, generate: vi.fn(), aiRequest: vi.fn(), request: vi.fn(), gatewayRequest: vi.fn(),
    gatewayOrigin: () => "https://gateway.test", resolveApp, openApp, openSettings,
  });
  bridge.register(1, "gallery");
  return { bridge, resolveApp, openApp, openSettings };
}

describe("D29 Settings deep links from Electron apps", () => {
  it("reaches Settings › Connect Apps with the service in the renderer", async () => {
    const { useUi } = await import("@desktop/renderer/src/stores/ui");
    useUi.getState().requestSettingsConnect("gmail");
    useUi.getState().requestSettingsSection("integrations");
    expect(useUi.getState().requestedSettingsSection).toBe("services");
    expect(useUi.getState().requestedSettingsConnect).toBe("gmail");
  });

  it("opens Settings at Connect Apps with the service, never through the app catalog", async () => {
    const { bridge, resolveApp, openApp, openSettings } = fixture();
    await bridge.openApp(sender, { name: "Connect Gmail", path: "settings://integrations?connect=gmail" });
    expect(openSettings).toHaveBeenCalledWith({ section: "integrations", connect: "gmail" }, expect.any(Function));
    expect(resolveApp).not.toHaveBeenCalled();
    expect(openApp).not.toHaveBeenCalled();
  });

  it("refuses any other settings:// path at the request schema", async () => {
    for (const path of ["settings://billing", "settings://integrations?connect=slack", "settings://integrations?connect=gmail&x=1"]) {
      expect(NativeAppOpenRequestSchema.safeParse({ name: "x", path }).success).toBe(false);
      const { bridge, openSettings } = fixture();
      await expect(bridge.openApp(sender, { name: "x", path })).rejects.toThrow();
      expect(openSettings).not.toHaveBeenCalled();
    }
  });
});
