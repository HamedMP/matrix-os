import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import { authMiddleware } from "../../packages/gateway/src/auth.js";
import { createNotificationPreferenceStore } from "../../packages/gateway/src/notifications/preferences-store.js";
import { createNotificationPreferenceRoutes } from "../../packages/gateway/src/notifications/routes.js";
import { registerDesktopNotificationSettingsIpc } from "../../desktop/src/main/notification-settings";
import type { AuthService } from "../../desktop/src/main/auth/auth-service";

it("carries the native settings revision through trusted IPC without overwriting a simultaneous mobile edit", async () => {
  const homePath = await mkdtemp(join(tmpdir(), "matrix-desktop-notifications-"));
  const TOKEN = "desktop-notification-test";
  vi.stubEnv("MATRIX_USER_ID", "user_owner");
  try {
    const store = createNotificationPreferenceStore({ homePath, ownerIds: ["user_owner"] });
    const app = new Hono();
    app.use("*", authMiddleware(TOKEN));
    app.route("/api/notifications", createNotificationPreferenceRoutes({ store }));
    const registrations = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>();
    let authGeneration = 3;
    const auth = {
      getToken: () => TOKEN, getGatewayOrigin: () => "https://runtime.test",
      getStatus: () => ({ signedIn: true, runtimeSlot: "review", authGeneration }),
    } as AuthService;
    const send = vi.fn((url: URL, init: RequestInit) => app.request(url, init));
    vi.stubGlobal("fetch", send);
    registerDesktopNotificationSettingsIpc({ handle: (channel, handler) => { registrations.set(channel, handler); } },
      { auth, isMainWindowSender: event => event === "trusted-main" });
    const session = { runtimeSlot: "review", authGeneration };
    const get = registrations.get("notifications:get-preferences")!;
    const update = registrations.get("notifications:update-preferences")!;
    await expect(get("embedded", session)).rejects.toThrow("Notification settings unavailable");
    expect(send).not.toHaveBeenCalled();
    const settings = await get("trusted-main", session) as Awaited<ReturnType<typeof store.load>>;
    expect(send.mock.calls[0]?.[0].toString()).toBe("https://runtime.test/api/notifications/preferences?runtime=review");
    expect(send.mock.calls[0]?.[1].headers).toMatchObject({ Authorization: `Bearer ${TOKEN}` });
    const principal = { userId: "user_owner", source: "configured-container" } as const;
    await store.save(principal, { ...settings, content: { ...settings.content, sound: false } });
    const desktopEdit = { ...settings, events: { ...settings.events, approval: false } };
    await expect(update("trusted-main", { ...session, preferences: desktopEdit })).resolves.toEqual({ status: "conflict" });
    expect(await store.load(principal)).toMatchObject({ revision: 1, events: { approval: true }, content: { sound: false } });
    authGeneration++;
    await expect(get("trusted-main", session)).rejects.toThrow("Notification settings unavailable");
    expect(send).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await rm(homePath, { recursive: true, force: true });
  }
});
