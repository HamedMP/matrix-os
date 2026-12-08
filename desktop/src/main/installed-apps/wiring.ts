// Startup wiring for installed apps (spec 2711). Called once after auth
// restore and the main window, so index.ts only forwards events. Order:
// records → (macOS) sweep, prune and the shim server → held deep link → reopen.
import { screen, shell } from "electron";
import type { NativeAppBridge } from "../embeds/native-app-bridge";
import { createNativeAppOpenResolver } from "../embeds/native-app-open";
import { fetchAppLaunchToken, resolveAppLaunchUrl } from "../embeds/app-launch";
import { requestGateway } from "../embeds/gateway-request";
import { createWebContentsView } from "../embeds/web-contents-view";
import type { LocalStore } from "../persistence/local-store";
import { fitWindowBoundsToWorkArea } from "../platform/window-bounds";
import { readInstalledAppOsLoad, type InstalledAppAuthSnapshot } from "./app-host";
import { installedAppPartition } from "./account-scope";
import { createInstalledAppBrowserWindow } from "./app-window";
import type { createInstalledAppDeepLinks } from "./deep-link";
import type { DesktopReleaseChannel } from "../../shared/channel-identity";
import { createMacInstalledApps } from "./mac-wiring";
import { createInstalledAppStore } from "./record-store";
import { createInstalledAppReopen, reopenEach } from "./reopen";
import { createInstalledAppsService } from "./service";
import type { InstallControl } from "./install-control";
import { createPlatformLaunchers, type PlatformLaunchers } from "./launcher-wiring";

export interface InstalledAppsWiringOptions {
  userData: string;
  store: Pick<LocalStore, "getInstalledAppWindowBounds" | "setInstalledAppWindowBounds" | "get" | "set" | "delete">;
  auth: {
    getStatus(): InstalledAppAuthSnapshot;
    getGatewayOrigin(): string;
    getToken(): string | null;
  };
  appBridge: Pick<NativeAppBridge, "register" | "unregister" | "initialParticipant" | "readAppOsBinding">;
  /** The shared app preload; app views get only its `--matrix-app-bridge` surface. */
  preloadPath: string;
  focusMain(): void;
  deepLinks: ReturnType<typeof createInstalledAppDeepLinks>;
  /** Routes a link opened with an app shim like any other Matrix deep link. */
  openUrl(url: string): void;
  channel: DesktopReleaseChannel;
  /** This channel's deep-link scheme, which Windows and Linux launchers run. */
  scheme: string;
  /** A preview pair's handle: its shims get their own server. */
  previewHandle?: string;
  /** Installs changed; the main window refreshes its list. */
  onChanged(): void;
  /** The control the installed-apps IPC was registered with; wired here, once. */
  installs: InstallControl;
}

function logFailure(label: string, error: unknown): void {
  console.warn(`[installed-apps] ${label}:`, error instanceof Error ? error.name : "UnknownError");
}

export function installInstalledApps(options: InstalledAppsWiringOptions) {
  const { auth, appBridge } = options;
  const records = createInstalledAppStore({ dir: options.userData });
  const resolveApp = createNativeAppOpenResolver({ getGatewayOrigin: () => auth.getGatewayOrigin(), getToken: () => auth.getToken() });
  const forgetWindowState = (installId: string) => options.store.setInstalledAppWindowBounds(installId, null);
  // Resolved during startup (the launcher command may need a file check).
  let launchers: PlatformLaunchers | null = null;

  const service = createInstalledAppsService({
    records,
    windowState: {
      load: (installId) => options.store.getInstalledAppWindowBounds(installId),
      save: (installId, bounds) => options.store.setInstalledAppWindowBounds(installId, bounds),
    },
    fitBounds: (bounds) => fitWindowBoundsToWorkArea(bounds, screen.getDisplayMatching({
      x: bounds.x ?? 0, y: bounds.y ?? 0, width: bounds.width, height: bounds.height,
    }).workArea),
    createWindow: (record, bounds, context) => createInstalledAppBrowserWindow({
      record,
      bounds,
      ...(context.appShim ? { appShim: context.appShim as Electron.AppShimHost } : {}),
      appDetails: launchers?.appDetails(record),
      getStatus: () => auth.getStatus(),
      resolveApp,
      focusMain: options.focusMain,
      launch: (target) => {
        const gatewayOrigin = auth.getGatewayOrigin();
        return resolveAppLaunchUrl({
          gatewayOrigin, slug: target.slug, appIdentity: target.appIdentity,
          fetchToken: () => fetchAppLaunchToken((url, init) => requestGateway(auth.getToken(), url, init), gatewayOrigin, target.slug),
        });
      },
      createView: async (window, target, onState, reload) => {
        // The installation this document may use for App OS, read before it loads.
        const appOs = readInstalledAppOsLoad(appBridge, target.slug, reload);
        const participant = await appBridge.initialParticipant(target.slug).catch((error: unknown) => {
          console.warn("[installed-apps] owner collaboration state unavailable", error instanceof Error ? error.name : "UnknownError");
          return null;
        });
        const appOsLoad = await appOs;
        return createWebContentsView({
          window,
          // The host opens a view only after the record's account scope and app identity matched.
          partition: installedAppPartition(record.accountScope, record.appIdentity, target.slug),
          allowedOrigins: [auth.getGatewayOrigin()],
          onState,
          disableWakeLocks: true,
          appBridge: {
            appIdentity: target.appIdentity,
            routeSlug: target.slug,
            preloadPath: options.preloadPath,
            participant,
            register: (senderId, appIdentity, routeSlug) => appBridge.register(senderId, appIdentity, routeSlug, appOsLoad),
            unregister: (senderId) => appBridge.unregister(senderId),
          },
        });
      },
    }),
  });

  const mac = process.platform === "darwin" ? createMacInstalledApps({
    records, channel: options.channel, ...(options.previewHandle ? { previewHandle: options.previewHandle } : {}),
    service, auth, forgetWindowState, focusMain: options.focusMain, openUrl: options.openUrl, onChanged: options.onChanged,
  }) : null;
  const reopen = createInstalledAppReopen({ store: {
    get: () => options.store.get("installedAppsReopen"),
    set: (value) => options.store.set("installedAppsReopen", value),
    delete: () => options.store.delete("installedAppsReopen"),
  } });

  /** macOS opens an install through its shim bundle (its own Dock identity); elsewhere, or failing that, a plain window. */
  async function launch(installId: string, launchOptions: { background?: boolean } = {}): Promise<void> {
    if (await mac?.launch(installId, launchOptions)) return;
    await service.open(installId);
  }

  /** What the Install and Uninstall UI may do (spec 2711, layer 4). */
  const { runStartup } = options.installs;
  options.installs.bind({
    mac,
    launchers: () => launchers,
    records,
    resolveApp,
    session: () => {
      const status = auth.getStatus();
      const { signedIn, runtimeSlot, authGeneration, platformHost } = status;
      return { signedIn, runtimeSlot, authGeneration, platformHost, ...(status.userId ? { userId: status.userId } : {}) };
    },
    closeWindow: (installId) => service.close(installId),
    launch: (installId) => launch(installId),
    reveal: (path) => shell.showItemInFolder(path),
    onChanged: options.onChanged,
  });

  const started = (async () => {
    // Whatever happens here, the renderer is told to re-read availability afterwards.
    await runStartup(async () => {
      await mac?.start().catch((error: unknown) => logFailure("app shims unavailable", error));
      launchers = await createPlatformLaunchers({
        platform: process.platform, userData: options.userData, records, scheme: options.scheme, auth, forgetWindowState,
      });
      await launchers?.installer.prune().catch((error: unknown) => logFailure("install prune failed", error));
    });
    options.deepLinks.ready((installId) => {
      void launch(installId).catch((error: unknown) => logFailure("could not open an app link", error));
    });
    await reopenEach(await reopen.take(), (installId) => launch(installId, { background: true }));
  })();

  return {
    open: (installId: string) => service.open(installId),
    focusedWindow: () => service.focusedWindow(),
    /** Resolves once records, shims, the held link and reopening are handled. */
    started,
    authChanged: (status: InstalledAppAuthSnapshot) => service.authChanged(status),
    /** Quit: remember open apps, stop taking links and shims, close app windows, and wait for their window state. */
    async dispose(): Promise<void> {
      options.deepLinks.detach();
      await reopen.save(service.openInstallIds()).catch((error: unknown) => logFailure("could not save open apps", error));
      await mac?.stop();
      await service.dispose();
    },
  };
}
