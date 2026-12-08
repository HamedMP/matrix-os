import { describe, expect, it, vi } from "vitest";
import { installInstalledApps } from "@desktop/main/installed-apps/wiring";
import { createInstallControl } from "@desktop/main/installed-apps/install-control";
import { createInstalledAppDeepLinks } from "@desktop/main/installed-apps/deep-link";

const open = vi.hoisted(() => vi.fn(async () => "opened"));
vi.mock("electron", () => ({ app: {}, screen: {}, shell: {}, BrowserWindow: class {} }));
vi.mock("@desktop/main/installed-apps/launcher-wiring", () => ({ createPlatformLaunchers: async () => null }));
vi.mock("@desktop/main/installed-apps/mac-wiring", () => ({ createMacInstalledApps: () => ({ start: vi.fn(), stop: vi.fn(), launch: () => false }) }));
vi.mock("@desktop/main/installed-apps/service", () => ({
  createInstalledAppsService: () => ({ open, authChanged: vi.fn(), openInstallIds: () => [], dispose: vi.fn() }),
}));

describe("installed window startup", () => {
  it("ignores a previous quit list at startup and sign-in, and still honors an explicit app link", async () => {
    const installId = "6f1c2a4e-2b7d-4c1a-9f3e-aaaaaaaaaaaa";
    const deepLinks = createInstalledAppDeepLinks({ schemes: ["matrixos"] });
    const status = { signedIn: true, authGeneration: 1, userId: "owner", runtimeSlot: "primary", platformHost: "https://gateway.test" };
    const store = { get: vi.fn().mockResolvedValue({ savedAt: Date.now(), installIds: [installId] }), set: vi.fn(), delete: vi.fn(),
      getInstalledAppWindowBounds: vi.fn(), setInstalledAppWindowBounds: vi.fn() };
    const installed = installInstalledApps({
      userData: "/unused", auth: { getStatus: () => status, getGatewayOrigin: () => status.platformHost, getToken: () => "test" },
      store,
      appBridge: { register: vi.fn(), unregister: vi.fn(), initialParticipant: vi.fn(), readAppOsBinding: vi.fn() },
      preloadPath: "/unused", focusMain: vi.fn(), openUrl: vi.fn(), onChanged: vi.fn(), channel: "dev", scheme: "matrixos",
      deepLinks, installs: createInstallControl(),
    });
    try {
      await installed.started;
      installed.authChanged(status);
      expect(open).not.toHaveBeenCalled();
      deepLinks.handle(`matrixos://app/${installId}`);
      await vi.waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith(installId));
    } finally { await installed.dispose(); }
  });
});
