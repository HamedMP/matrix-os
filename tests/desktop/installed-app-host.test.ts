import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInstalledAppHost, readInstalledAppOsLoad, type InstalledAppView } from "@desktop/main/installed-apps/app-host";
import { INSTALLED_APP_ACTION_URLS } from "@desktop/main/installed-apps/state-page";
import { NativeAppOpenError } from "@desktop/main/embeds/native-app-open";
import type { InstalledAppRecord } from "@desktop/main/installed-apps/record";
import type { AppLaunchResult } from "@desktop/main/embeds/app-launch";
import { installedAppAccountScope } from "@desktop/main/installed-apps/account-scope";

type Status = { signedIn: boolean; runtimeSlot: string; authGeneration: number; platformHost: string; userId?: string };
const ALICE = { platformHost: "https://app.matrix-os.com", userId: "user_alice" };
const signedIn = (overrides: Partial<Status> = {}): Status => ({ signedIn: true, runtimeSlot: "primary", authGeneration: 3, ...ALICE, ...overrides });
const signedOut = (authGeneration: number): Status => ({ signedIn: false, runtimeSlot: "primary", authGeneration, platformHost: ALICE.platformHost });

const RECORD: InstalledAppRecord = {
  installId: "6f1c2a4e-2b7d-4c1a-9f3e-1a2b3c4d5e6f",
  appIdentity: "notes", slug: "notes", runtimeSlot: "primary", accountScope: installedAppAccountScope(signedIn())!, name: "Notes",
  iconSha256: "a".repeat(64), bundlePath: null, cdHashes: [], createdAt: "2026-11-27T10:00:00.000Z",
};
const TARGET = { slug: "notes", name: "Notes", appIdentity: "notes" };
const LAUNCH_URL = "https://gateway.test/apps/notes/?launch=abc";

const flush = async () => { for (let index = 0; index < 10; index += 1) await Promise.resolve(); };

function setup(overrides: {
  status?: Status;
  resolveApp?: () => Promise<typeof TARGET>;
  launch?: () => Promise<AppLaunchResult>;
  loadUrl?: () => Promise<void>;
} = {}) {
  let status = overrides.status ?? signedIn();
  const shown: string[] = [];
  const window = {
    setTitle: vi.fn(),
    getContentSize: vi.fn((): [number, number] => [800, 600]),
    showState: vi.fn((kind: string) => { shown.push(kind); }),
    close: vi.fn(),
    isDestroyed: vi.fn(() => false),
  };
  const views: Array<InstalledAppView & { onState: (state: "loading" | "ready" | "failed") => void; reload: () => void }> = [];
  const resolveApp = vi.fn(overrides.resolveApp ?? (async () => TARGET));
  const launch = vi.fn(overrides.launch ?? (async (): Promise<AppLaunchResult> => ({ ok: true, url: LAUNCH_URL })));
  const createView = vi.fn(async (_target: typeof TARGET, onState: (state: "loading" | "ready" | "failed") => void, reload: () => void) => {
    const view = {
      onState,
      reload,
      setBounds: vi.fn(),
      attach: vi.fn(),
      loadUrl: vi.fn(overrides.loadUrl ?? (async () => undefined)),
      destroy: vi.fn(), getScale: () => 1.2, setScale: vi.fn(),
    };
    views.push(view);
    return view;
  });
  const focusMain = vi.fn();
  const host = createInstalledAppHost({
    record: RECORD, window, getStatus: () => status, resolveApp, launch, createView, focusMain,
  });
  return { host, window, shown, views, resolveApp, launch, createView, focusMain,
    setStatus: (next: typeof status) => { status = next; } };
}

describe("installed app window host", () => {
  beforeEach(() => { vi.spyOn(console, "warn").mockImplementation(() => undefined); });
  afterEach(() => { vi.restoreAllMocks(); });

  it("validates the app in the catalog, launches it through the session-token path and fills the window", async () => {
    const { host, window, shown, views, resolveApp, launch } = setup();
    await host.load();
    expect(shown).toEqual(["loading"]);
    expect(resolveApp).toHaveBeenCalledWith({ name: "Notes", path: "matrix-app:notes" });
    expect(launch).toHaveBeenCalledWith(TARGET);
    expect(views).toHaveLength(1);
    expect(views[0]!.setBounds).toHaveBeenCalledWith({ x: 0, y: 0, width: 800, height: 600 });
    expect(views[0]!.attach).toHaveBeenCalledOnce();
    expect(views[0]!.loadUrl).toHaveBeenCalledWith(LAUNCH_URL);
    expect(window.setTitle).toHaveBeenCalledWith("Notes");
    views[0]!.onState("ready");
    expect(host.state()).toBe("open");
  });

  // A launch URL works once, and a document keeps the installation it loaded with.
  it("loads the app again from a fresh launch when its view asks, and only from the current view", async () => {
    const { host, views, launch } = setup();
    await host.load();
    views[0]!.onState("ready");
    views[0]!.reload();
    await flush();
    expect(launch).toHaveBeenCalledTimes(2);
    expect(views).toHaveLength(2);
    expect(views[0]!.destroy).toHaveBeenCalledOnce();
    expect(views[1]!.loadUrl).toHaveBeenCalledWith(LAUNCH_URL);
    views[0]!.reload();
    await flush();
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it("binds the document to the installation its route slug names before it loads", async () => {
    const installation = { installation: "a".repeat(64), name: "Notes" } as never;
    const readAppOsBinding = vi.fn(async () => installation);
    const load = await readInstalledAppOsLoad({ readAppOsBinding }, "notes", vi.fn());
    expect(readAppOsBinding).toHaveBeenCalledWith("notes");
    expect(load.binding).toBe(installation);
  });

  it("loads the window again when another installation replaces the app, and not without one", async () => {
    const reload = vi.fn();
    const load = await readInstalledAppOsLoad({ readAppOsBinding: async () => null }, "notes", reload);
    expect(load.binding).toBeNull();
    load.onReplaced(null as never);
    expect(reload).not.toHaveBeenCalled();
    load.onReplaced({ installation: "b".repeat(64), name: "Notes" } as never);
    expect(reload).toHaveBeenCalledOnce();
  });

  it.each([
    ["signed out", { status: signedOut(3) }, "signed-out"],
    ["installed from another Matrix computer", { status: signedIn({ runtimeSlot: "work", authGeneration: 3 }) }, "missing"],
    ["installed by another account whose catalog has the same app", { status: signedIn({ userId: "user_bob" }) }, "missing"],
    ["installed by the same account on another Matrix platform", { status: signedIn({ platformHost: "https://staging.matrix-os.com" }) }, "missing"],
    ["deleted from the catalog", { resolveApp: async () => { throw new NativeAppOpenError("not-found", "installed app unavailable"); } }, "missing"],
    ["replaced by a different app under the same slug", { resolveApp: async () => ({ ...TARGET, appIdentity: "projects/notes" }) }, "missing"],
    ["a catalog that rejects the session", { resolveApp: async () => { throw new NativeAppOpenError("auth-required", "x"); } }, "signed-out"],
    ["an unreachable runtime", { resolveApp: async () => { throw new NativeAppOpenError("catalog-unavailable", "x"); } }, "unavailable"],
    ["an unexpected resolver error", { resolveApp: async () => { throw new Error("postgres: connection refused at /home/matrix"); } }, "unavailable"],
    ["a rejected launch credential", { launch: async (): Promise<AppLaunchResult> => ({ ok: false, state: "auth-required" }) }, "signed-out"],
    ["a failed launch", { launch: async (): Promise<AppLaunchResult> => ({ ok: false, state: "failed" }) }, "unavailable"],
    ["a launch that throws", { launch: async (): Promise<AppLaunchResult> => { throw new Error("raw"); } }, "unavailable"],
  ] as const)("shows a safe state, not the app, when %s", async (_label, overrides, expected) => {
    const { host, shown, views } = setup(overrides as never);
    await host.load();
    expect(shown.at(-1)).toBe(expected);
    expect(host.state()).toBe(expected);
    expect(views).toHaveLength(0);
  });

  it("zooms the app view, and nothing while a state page shows", async () => {
    const { host: { load, zoom }, views } = setup();
    zoom.setZoomFactor(1.5);
    expect(zoom.getZoomFactor()).toBe(1);
    await load();
    zoom.setZoomFactor(1.3);
    expect(zoom.getZoomFactor()).toBe(1.2);
    expect(views[0]!.setScale).toHaveBeenCalledExactlyOnceWith(1.3);
  });

  it("does not call the catalog while signed out", async () => {
    const { host, resolveApp } = setup({ status: signedOut(1) });
    await host.load();
    expect(resolveApp).not.toHaveBeenCalled();
  });

  it("refuses native browser products, which need the embedded browser lifecycle", async () => {
    const { host, launch } = setup({ resolveApp: async () => ({ slug: "browser-lab", name: "Browser", appIdentity: "matrix-browser" }) });
    await host.load();
    expect(host.state()).toBe("unavailable");
    expect(launch).not.toHaveBeenCalled();
  });

  it("replaces a view that fails to load with the unavailable state", async () => {
    const { host, shown, views } = setup();
    await host.load();
    views[0]!.onState("failed");
    expect(views[0]!.destroy).toHaveBeenCalledOnce();
    expect(shown.at(-1)).toBe("unavailable");
    const rejected = setup({ loadUrl: async () => { throw new Error("ERR_CONNECTION_REFUSED"); } });
    await rejected.host.load();
    expect(rejected.views[0]!.destroy).toHaveBeenCalledOnce();
    expect(rejected.host.state()).toBe("unavailable");
  });

  it("retries from a failure state and ignores retry while the app is open", async () => {
    let fail = true;
    const { host, views, resolveApp } = setup({
      resolveApp: async () => { if (fail) throw new NativeAppOpenError("catalog-unavailable", "x"); return TARGET; },
    });
    await host.load();
    fail = false;
    expect(host.handleNavigation(INSTALLED_APP_ACTION_URLS.retry)).toBe(true);
    await flush();
    await flush();
    expect(views).toHaveLength(1);
    views[0]!.onState("ready");
    host.handleNavigation(INSTALLED_APP_ACTION_URLS.retry);
    await flush();
    expect(resolveApp).toHaveBeenCalledTimes(2);
  });

  it("focuses Matrix from the signed-out state and treats other URLs as not ours", async () => {
    const { host, focusMain } = setup({ status: signedOut(1) });
    await host.load();
    expect(host.handleNavigation(INSTALLED_APP_ACTION_URLS.openMatrix)).toBe(true);
    expect(focusMain).toHaveBeenCalledOnce();
    expect(host.handleNavigation("https://installed-app.matrix-os.invalid/uninstall")).toBe(false);
    expect(host.handleNavigation("https://evil.test/retry")).toBe(false);
  });

  it("drops a superseded load so only the latest attempt creates a view", async () => {
    const releases: Array<() => void> = [];
    const { host, views } = setup({
      resolveApp: () => new Promise((resolve) => { releases.push(() => resolve(TARGET)); }),
    });
    const first = host.load();
    const second = host.load();
    releases[1]!();
    await second;
    releases[0]!();
    await first;
    expect(views).toHaveLength(1);
  });

  it("closes an open app when the session changes and reloads a signed-out window after sign-in", async () => {
    const open = setup();
    await open.host.load();
    open.host.authChanged(signedIn({ runtimeSlot: "primary", authGeneration: 3 }));
    expect(open.window.close).not.toHaveBeenCalled();
    open.host.authChanged(signedIn({ runtimeSlot: "work", authGeneration: 4 }));
    expect(open.window.close).toHaveBeenCalledOnce();

    const waiting = setup({ status: signedOut(1) });
    await waiting.host.load();
    waiting.setStatus(signedIn({ runtimeSlot: "primary", authGeneration: 2 }));
    waiting.host.authChanged(signedIn({ runtimeSlot: "primary", authGeneration: 2 }));
    await flush();
    await flush();
    expect(waiting.window.close).not.toHaveBeenCalled();
    expect(waiting.views).toHaveLength(1);
  });

  it("never opens the previous account's app after an account switch, even when the new catalog has the same slug", async () => {
    const { host, window, shown, views, resolveApp, launch, setStatus } = setup();
    await host.load();
    views[0]!.onState("ready");
    const bob = signedIn({ userId: "user_bob", authGeneration: 4 });
    setStatus(bob);
    host.authChanged(bob);
    expect(window.close).toHaveBeenCalledOnce();

    // A shortcut or Dock click after the switch reopens the same install record.
    const reopened = setup({ status: bob });
    await reopened.host.load();
    expect(reopened.shown.at(-1)).toBe("missing");
    expect(reopened.resolveApp).not.toHaveBeenCalled();
    expect(reopened.launch).not.toHaveBeenCalled();
    expect(reopened.views).toHaveLength(0);
    expect(resolveApp).toHaveBeenCalledOnce();
    expect(launch).toHaveBeenCalledOnce();
    expect(shown).toEqual(["loading"]);
  });

  it("resizes the app view with the window and tears it down on dispose", async () => {
    const { host, window, views } = setup();
    await host.load();
    window.getContentSize.mockReturnValue([1200, 900]);
    host.resize();
    expect(views[0]!.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 0, width: 1200, height: 900 });
    host.dispose();
    expect(views[0]!.destroy).toHaveBeenCalledOnce();
  });

  it("never creates a view for a load that settles after dispose", async () => {
    let release!: () => void;
    const { host, views, window } = setup({ resolveApp: () => new Promise((resolve) => { release = () => resolve(TARGET); }) });
    const pending = host.load();
    host.dispose();
    release();
    await pending;
    expect(views).toHaveLength(0);
    expect(window.showState).toHaveBeenCalledTimes(1);
  });
});

describe("installed window native controls", () => {
  it.each(["darwin", "win32", "linux"] as const)("closes only its own focused contents on %s", async (platform) => {
    const { EventEmitter } = await import("node:events");
    const contents = Object.assign(new EventEmitter(), {
      session: { setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn() },
      setWindowOpenHandler: vi.fn(),
    });
    class TestWindow extends EventEmitter {
      constructor(readonly options: Electron.BrowserWindowConstructorOptions) { super(); }
      webContents = contents;
      setWindowButtonVisibility = vi.fn();
      close = vi.fn();
      isFocused = vi.fn(() => true);
      isDestroyed = () => false;
    }
    vi.resetModules();
    vi.doMock("electron", () => ({ BrowserWindow: TestWindow, nativeTheme: { shouldUseDarkColors: false } }));
    const previous = Object.getOwnPropertyDescriptor(process, "platform")!;
    try {
      Object.defineProperty(process, "platform", { ...previous, value: platform });
      const { createInstalledAppBrowserWindow } = await import("@desktop/main/installed-apps/app-window");
      const focusMain = vi.fn();
      const { window } = createInstalledAppBrowserWindow({
        record: RECORD, bounds: { x: 10, y: 10, width: 900, height: 600, minWidth: 480, minHeight: 320 },
        getStatus: () => signedOut(1), resolveApp: vi.fn(), launch: vi.fn(), createView: vi.fn(), focusMain,
      });
      const win = window as unknown as TestWindow;
      expect(win.options.frame ?? true).toBe(true);
      expect(win.options.titleBarStyle).toBe("default");
      expect(win.options.closable ?? true).toBe(true);
      if (platform === "darwin") expect(win.setWindowButtonVisibility).toHaveBeenCalledWith(true);
      const event = { preventDefault: vi.fn() };
      const key = { type: "keyDown", key: "w", meta: platform === "darwin", control: platform !== "darwin" };
      win.isFocused.mockReturnValueOnce(false);
      contents.emit("before-input-event", event, key);
      contents.emit("before-input-event", event, { ...key, shift: true });
      expect(event.preventDefault).not.toHaveBeenCalled();
      expect(win.close).not.toHaveBeenCalled();
      contents.emit("before-input-event", event, key);
      expect(event.preventDefault).toHaveBeenCalledOnce();
      expect(win.close).toHaveBeenCalledOnce();
      expect(focusMain).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(process, "platform", previous);
      vi.doUnmock("electron");
    }
  });
});
