import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  runTool: vi.fn(async () => ({ stdout: "", stderr: "" })),
  launchablePath: vi.fn(),
  running: vi.fn(() => true),
  stopServer: vi.fn(() => { mocks.running.mockReturnValue(false); }),
  appsDir: "",
  uninstall: vi.fn(async () => true),
  showMessageBox: vi.fn(async () => ({ response: 0 })),
  buildMenu: null as null | ((record: unknown, shim: unknown) => unknown),
  menu: null as null | { uninstall(): void },
}));
vi.mock("electron", () => ({ app: { isPackaged: false, getAppPath: () => "/repo/desktop" }, dialog: { showMessageBox: mocks.showMessageBox },
  Menu: { buildFromTemplate: () => ({}) }, shell: {} }));
vi.mock("@desktop/main/installed-apps/mac-host", () => ({
  detectMacShimHost: async () => ({ appPath: "/A.app", bundleId: "com.matrix-os.dev", loaderPath: "/l", fallbackIcnsPath: "/i.icns" }),
  runTool: mocks.runTool,
}));
vi.mock("@desktop/main/installed-apps/mac-installer", () => ({
  createMacInstaller: (options: { appsDir: string }) => {
    mocks.appsDir = options.appsDir;
    return { sweep: async () => undefined, prune: async (): Promise<string[]> => [], launchablePath: mocks.launchablePath, uninstall: mocks.uninstall };
  },
}));
vi.mock("@desktop/main/installed-apps/shim-host", () => ({
  createAppShimHost: (options: { buildMenu: typeof mocks.buildMenu }) => {
    mocks.buildMenu = options.buildMenu;
    return { start: vi.fn(), stop: mocks.stopServer, running: mocks.running, quitShim: vi.fn() };
  },
}));
vi.mock("@desktop/main/installed-apps/shim-menu", () => ({
  shimMenuTemplate: (_name: string, handlers: { uninstall(): void }) => { mocks.menu = handlers; return []; },
}));

import { app } from "electron";
import { createMacInstalledApps } from "@desktop/main/installed-apps/mac-wiring";
import { installedAppAccountScope } from "@desktop/main/installed-apps/account-scope";

const ID = "6f1c2a4e-2b7d-4c1a-9f3e-000000000001";
const opened = (path = "/Apps/Notes.app") => expect(mocks.runTool).toHaveBeenCalledWith("/usr/bin/open", [path], expect.anything());

const ALICE = { signedIn: true, platformHost: "https://app.matrix-os.com", userId: "user_alice", runtimeSlot: "primary" };
const RECORD = { installId: ID, name: "Notes", bundlePath: "/Apps/Notes.app", accountScope: installedAppAccountScope(ALICE)! };
let status: { signedIn: boolean; platformHost: string; runtimeSlot: string; userId?: string } = ALICE;

async function started() {
  const mac = createMacInstalledApps({
    records: { get: async (installId: string) => (installId === ID ? RECORD : null) } as never, channel: "stable",
    service: { open: vi.fn(), window: () => null, reload: () => false, close: vi.fn(), saveNow: vi.fn() },
    auth: { getGatewayOrigin: () => "https://gw.test", getToken: () => null, getStatus: () => status },
    forgetWindowState: async () => undefined, focusMain: vi.fn(), openUrl: vi.fn(),
  });
  await mac.start();
  return mac;
}

describe("macOS installed-app wiring", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.running.mockReturnValue(true);
    mocks.launchablePath.mockResolvedValue("/Apps/Notes.app");
    delete process.env.MATRIX_INSTALLED_APPS_DIR;
    status = ALICE;
    mocks.showMessageBox.mockResolvedValue({ response: 0 });
  });

  describe("the shim menu's Uninstall", () => {
    async function chooseUninstall() {
      await started();
      mocks.buildMenu!(RECORD, {});
      mocks.menu!.uninstall();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    it("removes the install for the account that owns it, after confirmation", async () => {
      await chooseUninstall();
      expect(mocks.showMessageBox).toHaveBeenCalledOnce();
      expect(mocks.uninstall).toHaveBeenCalledWith(ID);
    });

    it.each([
      ["Matrix is signed out", { ...ALICE, signedIn: false }],
      ["another account is signed in", { ...ALICE, userId: "user_bob" }],
      ["another Matrix computer is selected", { ...ALICE, runtimeSlot: "work" }],
    ])("does nothing to the install while %s", async (_label, other) => {
      status = other;
      await chooseUninstall();
      expect(mocks.showMessageBox).not.toHaveBeenCalled();
      expect(mocks.uninstall).not.toHaveBeenCalled();
    });

    it("keeps the install when the owner signs out while the confirmation is open", async () => {
      mocks.showMessageBox.mockImplementation(async () => { status = { ...ALICE, signedIn: false }; return { response: 0 }; });
      await chooseUninstall();
      expect(mocks.showMessageBox).toHaveBeenCalledOnce();
      expect(mocks.uninstall).not.toHaveBeenCalled();
    });
  });

  it("opens the verified shim bundle once for repeated links to one install", async () => {
    const mac = await started();
    expect(await Promise.all([mac.launch(ID), mac.launch(ID)])).toEqual([true, true]);
    expect(mocks.launchablePath).toHaveBeenCalledOnce();
    opened();
  });

  it("does not open a shim whose verification finishes after Matrix starts quitting", async () => {
    const mac = await started();
    let verified!: (path: string) => void;
    mocks.launchablePath.mockReturnValue(new Promise((resolve) => { verified = resolve; }));
    const launching = mac.launch(ID);
    const stopping = mac.stop();
    verified("/Apps/Notes.app");
    expect(await launching).toBe(false);
    await stopping;
    expect(mocks.runTool).not.toHaveBeenCalled();
  });

  it("stops the shim server only after a shim launch already under way has finished", async () => {
    const mac = await started();
    let finish!: () => void;
    mocks.runTool.mockReturnValueOnce(new Promise((resolve) => { finish = () => resolve({ stdout: "", stderr: "" }); }));
    const launching = mac.launch(ID);
    await vi.waitFor(() => opened());
    const stopping = mac.stop();
    await Promise.resolve();
    expect(mocks.stopServer).not.toHaveBeenCalled();
    finish();
    await stopping;
    expect(await launching).toBe(true);
    expect(mocks.stopServer).toHaveBeenCalledOnce();
    expect(await mac.launch(ID)).toBe(false);
  });

  it("uses the apps folder override only in unpackaged runs", async () => {
    process.env.MATRIX_INSTALLED_APPS_DIR = "/tmp/e2e/Matrix Apps";
    await started();
    expect(mocks.appsDir).toBe("/tmp/e2e/Matrix Apps");
    Object.assign(app, { isPackaged: true });
    await started().finally(() => Object.assign(app, { isPackaged: false }));
    expect(mocks.appsDir).toMatch(/\/Applications\/Matrix Apps$/);
  });
});
