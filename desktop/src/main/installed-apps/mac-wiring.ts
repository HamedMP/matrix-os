// macOS wiring for installed apps (spec 2711, layer 3): host detection, the
// installer, the shim server and the shim's menu. Every Electron call is here;
// the logic it composes is Electron-free and unit-tested.
import { app, dialog, Menu, shell, type BrowserWindow } from "electron";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { installedAppAccountScope, type InstalledAppAccount } from "./account-scope";
import { appShimServerName, MATRIX_APPS_FOLDER } from "./mac-bundle";
import { detectMacShimHost, runTool } from "./mac-host";
import { buildShimIcon, fetchGatewayIcon } from "./mac-icon";
import { createMacInstaller, type MacInstaller, type MacInstallRequest } from "./mac-installer";
import type { InstalledAppStore } from "./record-store";
import type { InstalledAppRecord } from "./record";
import { createAppShimHost, type AppShimHostController, type AppShimLike } from "./shim-host";
import { shimMenuTemplate } from "./shim-menu";
import type { InstalledAppOpenContext, InstalledAppOpenResult } from "./controller";
import type { DesktopReleaseChannel } from "../../shared/channel-identity";

export interface MacInstalledAppsOptions {
  records: InstalledAppStore;
  channel: DesktopReleaseChannel;
  previewHandle?: string;
  service: {
    open(installId: string, context: InstalledAppOpenContext): Promise<InstalledAppOpenResult>;
    window(installId: string): BrowserWindow | null;
    reload(installId: string): boolean;
    close(installId: string): void;
    saveNow(installId: string): void;
  };
  auth: { getGatewayOrigin(): string; getToken(): string | null; getStatus(): InstalledAppAccount };
  forgetWindowState(installId: string): Promise<void>;
  focusMain(): void;
  openUrl(url: string): void;
  /** Installs changed: an app's own Uninstall… item or a start-up prune. */
  onChanged?(): void;
}

/** Unpacked runs (e2e) may point installs at a scratch folder; packaged builds always use ~/Applications. */
function matrixAppsDir(): string {
  const override = process.env.MATRIX_INSTALLED_APPS_DIR;
  if (!app.isPackaged && override && isAbsolute(override)) return override;
  return join(homedir(), "Applications", MATRIX_APPS_FOLDER);
}

function logFailure(label: string, error: unknown): void {
  console.warn(`[installed-apps] ${label}:`, error instanceof Error ? error.name : "UnknownError");
}

export function createMacInstalledApps(options: MacInstalledAppsOptions) {
  const { service } = options;
  const serverName = appShimServerName({
    channel: options.channel, packaged: app.isPackaged,
    ...(options.previewHandle ? { previewHandle: options.previewHandle } : {}),
  });
  let installer: MacInstaller | null = null;
  let shims: AppShimHostController | null = null;
  let stopped = false;
  // One launch under way per install (installs are capped at 64); repeat links
  // share it. Each settles within its codesign and `open` timeouts, so quit drains it.
  const launching = new Map<string, Promise<boolean>>();

  /** The install, only while the account and computer that installed it are signed in. */
  async function ownedRecord(installId: string): Promise<InstalledAppRecord | null> {
    const scope = installedAppAccountScope(options.auth.getStatus());
    const record = scope ? await options.records.get(installId) : null;
    return record?.accountScope === scope ? record : null;
  }

  /** Every uninstall path (shim menu and Install UI) goes through here, so ownership is checked once, at removal. */
  async function uninstall(installId: string): Promise<boolean> {
    if (!installer) throw new Error("Installed apps are unavailable");
    if (!(await ownedRecord(installId))) return false;
    service.close(installId);
    shims?.quitShim(installId);
    const removed = await installer.uninstall(installId);
    if (removed) options.onChanged?.();
    return removed;
  }

  async function confirmUninstall(record: InstalledAppRecord): Promise<void> {
    // Signed out or another account: bring Matrix forward instead of offering removal.
    if (!(await ownedRecord(record.installId))) {
      options.focusMain();
      return;
    }
    const parent = service.window(record.installId);
    const prompt = {
      type: "warning" as const, message: `Uninstall ${record.name}?`,
      detail: "This removes the app from Applications. Its files and data stay in Matrix.",
      buttons: ["Uninstall", "Cancel"], defaultId: 1, cancelId: 1,
    };
    const { response } = parent ? await dialog.showMessageBox(parent, prompt) : await dialog.showMessageBox(prompt);
    // `uninstall` checks ownership again: the session may have changed while the dialog was open.
    if (response === 0 && !(await uninstall(record.installId))) {
      console.warn("[installed-apps] uninstall skipped: the session changed during confirmation");
    }
  }

  function buildMenu(record: InstalledAppRecord, shim: AppShimLike) {
    return Menu.buildFromTemplate(shimMenuTemplate(record.name, {
      reload: () => { if (!service.reload(record.installId)) void service.open(record.installId, { appShim: shim }); },
      openInMatrix: () => options.focusMain(),
      showInFinder: () => { if (record.bundlePath) shell.showItemInFolder(record.bundlePath); },
      uninstall: () => { void confirmUninstall(record).catch((error: unknown) => logFailure("uninstall failed", error)); },
    }));
  }

  async function confirmRestart(): Promise<boolean> {
    const { response } = await dialog.showMessageBox({
      type: "info", message: "Restart Matrix to finish updating",
      detail: "Installed apps open again after Matrix restarts.",
      buttons: ["Restart", "Later"], defaultId: 0, cancelId: 1,
    });
    return response === 0;
  }

  async function launchShim(installId: string, launchOptions: { background?: boolean }): Promise<boolean> {
    if (stopped || !shims?.running() || !installer) return false;
    try {
      // Verify the bundle before macOS launches it; a stale install is forgotten here.
      const bundlePath = await installer.launchablePath(installId);
      // Matrix may have started quitting during verification: a shim opened now
      // would find no server and start Matrix again.
      if (!bundlePath || stopped || !shims?.running()) return false;
      await runTool("/usr/bin/open", [...(launchOptions.background ? ["-g"] : []), bundlePath], { signal: AbortSignal.timeout(10_000) });
      return true;
    } catch (error: unknown) {
      logFailure("could not launch an installed app", error);
      return false;
    }
  }

  return {
    serverName,

    /** After records load: sweep and prune bundles, then serve this channel's shims. */
    async start(): Promise<void> {
      const host = await detectMacShimHost({ execPath: process.execPath, appPath: app.getAppPath(), isPackaged: app.isPackaged });
      if (!host) return;
      installer = createMacInstaller({
        appsDir: matrixAppsDir(),
        records: options.records,
        host: { ...host, serverName },
        makeIcon: async (slug) => buildShimIcon({
          png: await fetchGatewayIcon({
            fetchFn: (url, init) => fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(10_000) }),
            gatewayOrigin: options.auth.getGatewayOrigin(),
            token: options.auth.getToken(),
            slug,
          }),
          fallbackIcnsPath: host.fallbackIcnsPath,
          execFile: runTool,
          tmpDir: join(tmpdir(), "matrix-app-icons"),
        }),
        codesign: runTool,
        forgetWindowState: options.forgetWindowState,
      });
      await installer.sweep().catch((error: unknown) => logFailure("bundle sweep failed", error));
      const pruned = await installer.prune().catch((error: unknown) => {
        logFailure("install prune failed", error);
        return [];
      });
      if (pruned.length > 0) options.onChanged?.();
      shims = createAppShimHost({
        app, platform: process.platform, serverName, records: options.records,
        service, buildMenu, openUrl: options.openUrl, confirmRestart,
      });
      shims.start();
    },

    /** True once the installer and this channel's shim server are running. */
    available(): boolean {
      return installer !== null && Boolean(shims?.running());
    },

    install(request: MacInstallRequest): Promise<InstalledAppRecord> {
      if (!installer) return Promise.reject(new Error("Installed apps are unavailable"));
      return installer.install(request);
    },

    uninstall,

    /** Opens the install through its shim bundle, so the window gets its own Dock identity. False when it can't. */
    launch(installId: string, launchOptions: { background?: boolean } = {}): Promise<boolean> {
      if (stopped) return Promise.resolve(false);
      const pending = launching.get(installId);
      if (pending) return pending;
      const run = launchShim(installId, launchOptions).finally(() => { launching.delete(installId); });
      launching.set(installId, run);
      return run;
    },

    /** Quit: take no new launches, let any under way finish, then stop the shim server. */
    async stop(): Promise<void> {
      stopped = true;
      await Promise.allSettled([...launching.values()]);
      shims?.stop();
    },
  };
}
