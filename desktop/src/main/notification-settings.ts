import { createNotificationSettingsClient, type NotificationSettingsClient } from "@matrix-os/contracts/notifications";
import { INVOKE_CHANNELS, type InvokeRequest } from "../shared/ipc-contract";
import type { DesktopNotificationSession } from "../shared/notification-ipc";
import type { AuthService } from "./auth/auth-service";

type Channel = "notifications:get-preferences" | "notifications:update-preferences" | "notifications:list-devices"
  | "notifications:update-device" | "notifications:send-test";

function sessionCurrent(auth: AuthService, expected: DesktopNotificationSession): boolean {
  const status = auth.getStatus();
  return status.signedIn && status.runtimeSlot === expected.runtimeSlot && status.authGeneration === expected.authGeneration;
}

export function registerDesktopNotificationSettingsIpc(ipc: {
  handle(channel: string, listener: (event: unknown, payload: unknown) => Promise<unknown>): void;
}, options: { auth: AuthService; isMainWindowSender(event: unknown): boolean }) {
  const { auth, isMainWindowSender } = options;
  function bind<K extends Channel>(channel: K, run: (client: NotificationSettingsClient, signal: AbortSignal,
    request: InvokeRequest<K>) => Promise<unknown>) {
    ipc.handle(channel, async (event, payload) => {
      const contract = INVOKE_CHANNELS[channel];
      const parsed = contract.request.safeParse(payload);
      if (!isMainWindowSender(event) || !parsed.success || !sessionCurrent(auth, parsed.data)) {
        throw new Error("Notification settings unavailable");
      }
      const request = parsed.data as InvokeRequest<K>;
      const token = auth.getToken();
      if (!token) throw new Error("Notification settings unavailable");
      const origin = auth.getGatewayOrigin();
      const session = parsed.data;
      const signal = AbortSignal.timeout(10_000);
      const client = createNotificationSettingsClient((path, init) => {
        if (!sessionCurrent(auth, session)) throw new Error("Notification settings unavailable");
        const url = new URL(path, origin);
        if (session.runtimeSlot !== "primary") url.searchParams.set("runtime", session.runtimeSlot);
        return fetch(url, { ...init, signal, redirect: "error", headers: {
          ...init.headers, Authorization: `Bearer ${token}`, Accept: "application/json",
        } });
      });
      const result = await run(client, signal, request);
      if (!sessionCurrent(auth, session)) throw new Error("Notification settings unavailable");
      return contract.response.parse(result);
    });
  }
  bind("notifications:get-preferences", (client, signal) => client.getPreferences(signal));
  bind("notifications:update-preferences", (client, signal, request) => client.putPreferences(signal, request.preferences));
  bind("notifications:list-devices", (client, signal) => client.listDevices(signal));
  bind("notifications:update-device", (client, signal, request) => client.patchDevice(signal, request.deviceId, request.patch));
  bind("notifications:send-test", (client, signal, request) => client.sendTest(signal, request.deviceId));
}
