import { Notification, powerMonitor, type BrowserWindow } from "electron";
import { randomUUID } from "node:crypto";
import type { DesktopNotificationOpen } from "../shared/notification-ipc";
import type { InvokeRequest } from "../shared/ipc-contract";
import type { AuthService } from "./auth/auth-service";
import type { LocalStore } from "./persistence/local-store";
import { createDesktopNotificationClient } from "./notification-client";

export async function createDesktopNotificationRuntime(options: {
  store: LocalStore;
  auth: AuthService;
  appVersion: string;
  window(): BrowserWindow | null;
  open(link: DesktopNotificationOpen): void;
  setBadge(count: number): void;
}) {
  const savedDeviceId = await options.store.get("notificationDeviceId");
  const deviceId = savedDeviceId ?? randomUUID();
  if (!savedDeviceId) void options.store.set("notificationDeviceId", deviceId).catch((error: unknown) => {
    console.warn("[notifications] Device identity unavailable", error instanceof Error ? error.name : "UnknownError");
  });
  const client = createDesktopNotificationClient({
    deviceId,
    appVersion: options.appVersion,
    connection() {
      const token = options.auth.getToken();
      const status = options.auth.getStatus();
      return token && status.signedIn ? { token, origin: status.platformHost, runtimeSlot: status.runtimeSlot,
        authGeneration: status.authGeneration } : null;
    },
    windowState() {
      const win = options.window();
      return { visible: win?.isVisible() === true && !win.isMinimized(), focused: win?.isFocused() === true };
    },
    systemIdleSeconds: () => powerMonitor.getSystemIdleTime(),
    isScreenLocked: () => powerMonitor.getSystemIdleState(1) === "locked",
    supported: () => Notification.isSupported(),
    makeNotification(view, sound) {
      const notification = new Notification({ title: view.title, body: view.body ?? "", silent: !sound });
      return { onShow: listener => { notification.once("show", listener); }, onFailure: listener => { notification.once("failed", listener); },
        onClick: listener => { notification.once("click", listener); }, onClose: listener => { notification.once("close", listener); },
        show: () => notification.show(), close: () => notification.close() };
    },
    openTarget: (target, session) => options.open({ target, session }),
    setBadge: options.setBadge,
  });
  powerMonitor.on("lock-screen", client.lock);
  powerMonitor.on("unlock-screen", client.unlock);
  powerMonitor.on("suspend", client.suspend);
  powerMonitor.on("resume", client.resume);
  client.refreshConnection();
  return {
    ...client,
    legacy({ threadId, title, body, session }: InvokeRequest<"notify">) {
      const sessionCurrent = () => {
        const status = options.auth.getStatus();
        return status.signedIn && status.authGeneration === session.authGeneration && status.runtimeSlot === session.runtimeSlot;
      };
      // This IPC only accepts renderer-local kernel threads, which have no router event.
      if (!sessionCurrent() || !Notification.isSupported()) return;
      const notification = new Notification({ title, body });
      notification.once("click", () => { if (sessionCurrent()) options.open({ target: { type: "thread", threadId }, session }); });
      notification.show();
    },
    dispose() {
      powerMonitor.off("lock-screen", client.lock);
      powerMonitor.off("unlock-screen", client.unlock);
      powerMonitor.off("suspend", client.suspend);
      powerMonitor.off("resume", client.resume);
      client.dispose();
    },
  };
}
