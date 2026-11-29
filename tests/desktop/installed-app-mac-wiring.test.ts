import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  runTool: vi.fn(async () => ({ stdout: "", stderr: "" })),
  launchablePath: vi.fn(),
  running: vi.fn(() => true),
  appsDir: "" as string,
  stopServer: vi.fn(() => { mocks.running.mockReturnValue(false); }),
}));

vi.mock("electron", () => ({
  app: { isPackaged: false, getAppPath: () => "/repo/desktop" },
  dialog: { showMessageBox: vi.fn() },
  Menu: { buildFromTemplate: vi.fn() },
  shell: { showItemInFolder: vi.fn() },
}));
vi.mock("@desktop/main/installed-apps/mac-host", () => ({
  detectMacShimHost: async () => ({ appPath: "/A.app", bundleId: "com.matrix-os.dev", loaderPath: "/l", fallbackIcnsPath: "/i.icns" }),
  runTool: mocks.runTool,
}));
vi.mock("@desktop/main/installed-apps/mac-installer", () => ({
  createMacInstaller: (options: { appsDir: string }) => {
    mocks.appsDir = options.appsDir;
    return { sweep: async () => undefined, prune: async (): Promise<string[]> => [], launchablePath: mocks.launchablePath };
  },
}));
vi.mock("@desktop/main/installed-apps/shim-host", () => ({
  createAppShimHost: () => ({ start: vi.fn(), stop: mocks.stopServer, running: mocks.running, quitShim: vi.fn() }),
}));

import { app } from "electron";
import { createMacInstalledApps } from "@desktop/main/installed-apps/mac-wiring";

const INSTALL_ID = "6f1c2a4e-2b7d-4c1a-9f3e-000000000001";

function setup() {
  return createMacInstalledApps({
    records: {} as never,
    channel: "stable",
    service: { open: vi.fn(), window: () => null, reload: () => false, close: vi.fn(), saveNow: vi.fn() },
    auth: { getGatewayOrigin: () => "https://gw.test", getToken: () => null },
    forgetWindowState: async () => undefined,
    focusMain: vi.fn(),
    openUrl: vi.fn(),
  });
}

describe("macOS installed-app wiring", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.running.mockReturnValue(true);
    delete process.env.MATRIX_INSTALLED_APPS_DIR;
  });

  it("opens the verified shim bundle", async () => {
    const mac = setup();
    await mac.start();
    mocks.launchablePath.mockResolvedValue("/Apps/Notes.app");
    expect(await mac.launch(INSTALL_ID)).toBe(true);
    expect(mocks.runTool).toHaveBeenCalledWith("/usr/bin/open", ["/Apps/Notes.app"], expect.anything());
  });

  it("does not open a shim whose verification finishes after Matrix starts quitting", async () => {
    const mac = setup();
    await mac.start();
    let verified!: (path: string) => void;
    mocks.launchablePath.mockReturnValue(new Promise((resolve) => { verified = resolve; }));
    const launching = mac.launch(INSTALL_ID);
    const stopping = mac.stop();
    verified("/Apps/Notes.app");
    expect(await launching).toBe(false);
    await stopping;
    expect(mocks.runTool).not.toHaveBeenCalledWith("/usr/bin/open", expect.anything(), expect.anything());
  });

  it("stops the shim server only after a shim launch already under way has finished", async () => {
    const mac = setup();
    await mac.start();
    mocks.launchablePath.mockResolvedValue("/Apps/Notes.app");
    let opened!: () => void;
    mocks.runTool.mockReturnValueOnce(new Promise((resolve) => { opened = () => resolve({ stdout: "", stderr: "" }); }));
    const launching = mac.launch(INSTALL_ID);
    await vi.waitFor(() => expect(mocks.runTool).toHaveBeenCalledWith("/usr/bin/open", ["/Apps/Notes.app"], expect.anything()));
    const stopping = mac.stop();
    await Promise.resolve();
    expect(mocks.stopServer).not.toHaveBeenCalled();
    expect(await mac.launch(INSTALL_ID)).toBe(false);
    opened();
    await stopping;
    expect(await launching).toBe(true);
    expect(mocks.stopServer).toHaveBeenCalledOnce();
  });

  it("uses the apps folder override only in unpackaged runs", async () => {
    process.env.MATRIX_INSTALLED_APPS_DIR = "/tmp/e2e/Matrix Apps";
    await setup().start();
    expect(mocks.appsDir).toBe("/tmp/e2e/Matrix Apps");
  });

  it("ignores the apps folder override in packaged builds", async () => {
    process.env.MATRIX_INSTALLED_APPS_DIR = "/tmp/e2e/Matrix Apps";
    Object.assign(app, { isPackaged: true });
    try {
      await setup().start();
    } finally {
      Object.assign(app, { isPackaged: false });
    }
    expect(mocks.appsDir).toMatch(/\/Applications\/Matrix Apps$/);
  });
});
