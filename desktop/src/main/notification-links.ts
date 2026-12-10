import { CanonicalChatIdSchema } from "@matrix-os/contracts";
import { INVOKE_CHANNELS } from "../shared/ipc-contract";
import type { AuthService } from "./auth/auth-service";
import { registerDesktopNotificationSettingsIpc } from "./notification-settings";
import type { DesktopNotificationView, DesktopNotificationOpen } from "../shared/notification-ipc";

export function createDesktopNotificationLinks(options: {
  schemes: readonly string[];
  send(link: DesktopNotificationOpen): boolean;
}) {
  let pending: DesktopNotificationOpen | null = null;
  let listening = false;

  function open(link: DesktopNotificationOpen) {
    pending = listening && options.send(link) ? null : link;
  }
  return {
    open,
    handle(url: string): boolean {
      const match = /^([a-z][a-z0-9+.-]*):\/\/chat\/([a-zA-Z0-9_-]+)$/.exec(url);
      if (!match || !options.schemes.includes(match[1]!)) return false;
      const chatId = CanonicalChatIdSchema.safeParse(match[2]);
      if (!chatId.success) return false;
      open({ target: { type: "chat", chatId: chatId.data } });
      return true;
    },
    take(): DesktopNotificationOpen | null {
      listening = true;
      const link = pending;
      pending = null;
      return link;
    },
    rendererReset() { listening = false; },
    authChanged() {
      listening = false;
      if (pending?.session) pending = null;
    },
  };
}

export function registerDesktopNotificationIpc(ipc: {
  handle(channel: string, listener: (event: unknown, payload: unknown) => Promise<unknown>): void;
}, options: {
  isMainWindowSender(event: unknown): boolean;
  setView(view: DesktopNotificationView): void;
  take(): DesktopNotificationOpen | null;
  settingsAuth?: AuthService;
}) {
  if (options.settingsAuth) registerDesktopNotificationSettingsIpc(ipc, { auth: options.settingsAuth, isMainWindowSender: options.isMainWindowSender });
  ipc.handle("notifications:view", async (event, payload) => {
    const parsed = INVOKE_CHANNELS["notifications:view"].request.safeParse(payload);
    if (!options.isMainWindowSender(event) || !parsed.success) throw new Error("invalid request");
    options.setView(parsed.data);
    return { ok: true };
  });
  ipc.handle("notifications:take-link", async (event, payload) => {
    const parsed = INVOKE_CHANNELS["notifications:take-link"].request.safeParse(payload ?? {});
    if (!options.isMainWindowSender(event) || !parsed.success) throw new Error("invalid request");
    return { link: options.take() };
  });
}
