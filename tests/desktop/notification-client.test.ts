import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_NOTIFICATION_PREFERENCES, NotificationClientFrameSchema, NotificationServerFrameSchema,
  type NotificationClientFrame, type NotificationServerFrame } from "@matrix-os/contracts";
import { Hono } from "hono";
import { createNotificationPreferenceRoutes } from "../../packages/gateway/src/notifications/routes";
import { createDesktopNotificationClient } from "../../desktop/src/main/notification-client";
import { createDesktopNotificationLinks, registerDesktopNotificationIpc } from "../../desktop/src/main/notification-links";

const CHAT_ID = "chat_exact_approval";
const NOTICE_ID = "340eff65-745c-415a-9cc9-00c901652b9b";
const SESSION = { origin: "https://runtime.example", token: "runtime-token", runtimeSlot: "qa", authGeneration: 3 };
const NOTIFICATION = NotificationServerFrameSchema.parse({ type: "show", notification: { id: NOTICE_ID, kind: "approval",
  title: "Matrix OS", body: "Your agent needs approval", target: { type: "chat", chatId: CHAT_ID }, urgency: "high" } });

class FakeSocket extends EventTarget {
  readyState = 1;
  outbound: NotificationClientFrame[] = [];
  close() { this.readyState = 3; this.dispatchEvent(new Event("close")); }
  send(text: string) { this.outbound.push(NotificationClientFrameSchema.parse(JSON.parse(text))); }
  receive(frame: NotificationServerFrame) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(NotificationServerFrameSchema.parse(frame)) }));
  }
  ready() { this.dispatchEvent(new Event("open")); this.receive({ type: "ready" }); }
}
function fixture(fetchPreferences: typeof fetch = async () => Response.json({ preferences: DEFAULT_NOTIFICATION_PREFERENCES })) {
  vi.useFakeTimers();
  const state = { connection: SESSION as typeof SESSION | null, idle: 0, visible: true, focused: false, locked: false };
  const sockets: FakeSocket[] = [];
  const handlers: { show?: () => void; close?: () => void; failure?: () => void; click?: () => void } = {};
  const notice = {
    onShow(listener: () => void) { handlers.show = listener; }, onClose(listener: () => void) { handlers.close = listener; },
    onClick(listener: () => void) { handlers.click = listener; }, onFailure(listener: () => void) { handlers.failure = listener; },
    show: vi.fn(), close: vi.fn(() => handlers.close?.()),
  };
  const openTarget = vi.fn(), setBadge = vi.fn();
  const makeNotification = vi.fn(() => notice);
  const makeSocket = vi.fn((_url: string, _token: string) => {
    const socket = new FakeSocket(); sockets.push(socket); return socket;
  });
  const client = createDesktopNotificationClient({ connection: () => state.connection, deviceId: "desktop_notification_device", appVersion: "1",
    windowState: () => ({ visible: state.visible, focused: state.focused }), systemIdleSeconds: () => state.idle,
    isScreenLocked: () => state.locked, supported: () => true, fetch: fetchPreferences, makeNotification, openTarget, setBadge,
    createSocket: (url, token) => makeSocket(url, token) as unknown as WebSocket });
  client.refreshConnection();
  const socket = sockets[0]!;
  socket.ready();
  return { client, sockets, socket, state, handlers, notice, makeNotification, makeSocket, openTarget, setBadge };
}
afterEach(() => vi.useRealTimers());

describe("Electron notification client", () => {
  it("uses a runtime-scoped bearer socket, acknowledges OS display, and opens an exact target once", () => {
    const { client, socket, notice, makeSocket, handlers, openTarget } = fixture();
    expect(makeSocket).toHaveBeenCalledExactlyOnceWith("wss://runtime.example/ws/notifications?runtime=qa", "runtime-token");
    expect(socket.outbound).toEqual([
      { type: "hello", surface: "electron", appVersion: "1", permission: "granted", deviceId: "desktop_notification_device" },
      { type: "presence", attended: true, idleMs: 0, locked: false, visible: true, focused: false, viewingChatId: null, runActiveInView: false },
    ]);
    socket.receive(NOTIFICATION);
    expect(notice.show).toHaveBeenCalledOnce();
    expect(socket.outbound.some(frame => frame.type === "ack")).toBe(false);
    handlers.show?.();
    expect(socket.outbound.at(-1)).toEqual({ type: "ack", id: NOTICE_ID, outcome: "displayed" });
    handlers.click?.();
    handlers.click?.();
    expect(openTarget).toHaveBeenCalledExactlyOnceWith({ type: "chat", chatId: CHAT_ID }, { runtimeSlot: "qa", authGeneration: 3 });
    expect(socket.outbound.at(-1)).toEqual({ type: "clicked", id: NOTICE_ID });
    expect(notice.close).toHaveBeenCalledOnce();
    client.dispose();
  });

  it("applies the selected computer’s saved sound and idle cutoff from the production preference response", async () => {
    const settings = { ...DEFAULT_NOTIFICATION_PREFERENCES,
      content: { ...DEFAULT_NOTIFICATION_PREFERENCES.content, sound: false },
      phone: { ...DEFAULT_NOTIFICATION_PREFERENCES.phone, awayAfterSeconds: 60 as const } };
    const app = new Hono();
    const route = createNotificationPreferenceRoutes({
      getPrincipal: () => ({ source: "jwt", userId: "user_test" }),
      store: { assertOwner: vi.fn(), load: async () => settings, save: async () => settings, updateLegacy: async () => settings },
    });
    app.route("/api/notifications", route);
    const fetchPreferences: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      return app.request(url, init);
    };
    const signedRequest = vi.fn(fetchPreferences);
    const { client, socket, state, makeNotification } = fixture(signedRequest);
    await vi.advanceTimersByTimeAsync(200);
    socket.receive(NOTIFICATION);
    expect(makeNotification).toHaveBeenCalledWith(expect.objectContaining({ id: NOTICE_ID }), false);
    expect(String(signedRequest.mock.calls[0]?.[0])).toBe("https://runtime.example/api/notifications/preferences?runtime=qa");
    state.idle = 70;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(socket.outbound.at(-1)).toMatchObject({ type: "presence", attended: false, idleMs: 70_000 });
    client.dispose();
  });

  it("uses the latest chat focus, reports lock after one minute, and closes notices on resolve", async () => {
    const { client, socket, notice, makeNotification, state } = fixture();
    state.focused = true;
    client.setView({ runtimeSlot: "qa", authGeneration: 3, viewingChatId: CHAT_ID, runActiveInView: true });
    socket.receive(NOTIFICATION);
    expect(socket.outbound.at(-1)).toEqual({ type: "ack", id: NOTICE_ID, outcome: "inline" });
    expect(makeNotification).not.toHaveBeenCalled();
    state.focused = false;
    socket.receive(NOTIFICATION);
    socket.receive({ type: "resolve", ids: [NOTICE_ID] });
    expect(notice.close).toHaveBeenCalledOnce();
    state.locked = true;
    client.lock();
    await vi.advanceTimersByTimeAsync(59_999);
    expect(socket.outbound.at(-1)).toMatchObject({ type: "presence", locked: false, focused: false });
    await vi.advanceTimersByTimeAsync(1);
    expect(socket.outbound.at(-1)).toMatchObject({ type: "presence", locked: true, attended: false });
    client.dispose();
  });

  it("preserves the Dock badge on socket loss and returns to a ready router when available", async () => {
    const { client, socket, sockets, setBadge } = fixture();
    try {
      socket.receive({ type: "badge", count: 7 });
      socket.close();
      expect(setBadge.mock.calls).toEqual([[7]]);
      await vi.advanceTimersByTimeAsync(2_000);
      const replacement = sockets[1]!;
      replacement.ready();
      socket.receive({ type: "badge", count: 3 });
      expect(setBadge.mock.calls).toEqual([[7]]);
      replacement.receive({ type: "badge", count: 2 });
      expect(setBadge.mock.calls).toEqual([[7], [2]]);
    } finally { client.dispose(); }
  });

  it("restores the latest renderer badge when reconnecting to an older gateway and clears it on logout", async () => {
    const { client, socket, sockets, state, setBadge } = fixture();
    const scope = { runtimeSlot: SESSION.runtimeSlot, authGeneration: SESSION.authGeneration };
    try {
      client.setRendererBadge(4, scope);
      socket.receive({ type: "badge", count: 7 });
      client.setRendererBadge(5, scope);
      expect(setBadge.mock.calls).toEqual([[4], [7]]);
      socket.close();
      await vi.advanceTimersByTimeAsync(2_000);
      sockets[1]!.ready();
      expect(setBadge.mock.calls).toEqual([[4], [7], [5]]);

      state.connection = null;
      client.refreshConnection();
      client.setRendererBadge(9, scope);
      expect(setBadge.mock.calls).toEqual([[4], [7], [5], [0]]);
    } finally { client.dispose(); }
  });

  it("clears old-generation timers and dismisses notifications before connecting to another runtime", async () => {
    const { client, socket, sockets, notice, handlers, state, makeNotification, openTarget, setBadge } = fixture();
    socket.receive(NOTIFICATION);
    const clickFromPreviousGeneration = handlers.click;
    socket.receive({ type: "badge", count: 7 });
    state.connection = { ...SESSION, runtimeSlot: "primary", authGeneration: 4 };
    client.refreshConnection();
    expect(socket.readyState).toBe(3);
    expect(notice.close).toHaveBeenCalledOnce();
    expect(setBadge.mock.calls).toEqual([[7], [0]]);
    socket.receive(NOTIFICATION);
    clickFromPreviousGeneration?.();
    expect(openTarget).not.toHaveBeenCalled();
    expect(makeNotification).toHaveBeenCalledOnce();
    sockets[1]!.ready();
    client.dispose();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sockets).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("main-window notification navigation", () => {
  it("takes a cold exact-chat link and rejects injected routes or untrusted IPC", async () => {
    const links = createDesktopNotificationLinks({ schemes: ["matrixos"], send: vi.fn(() => true) });
    expect(links.handle(`matrixos://chat/${CHAT_ID}/outside`)).toBe(false);
    expect(links.handle(`matrixos://chat/${CHAT_ID}?redirect=https://example.com`)).toBe(false);
    expect(links.handle(`matrixos://chat/${CHAT_ID}`)).toBe(true);
    const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>();
    const setView = vi.fn();
    registerDesktopNotificationIpc({ handle: (name, handler) => { handlers.set(name, handler); } },
      { isMainWindowSender: sender => sender === "main", setView, take: links.take });
    const takeLink = handlers.get("notifications:take-link")!;
    const view = handlers.get("notifications:view")!;
    await expect(takeLink("embed", {})).rejects.toThrow("invalid request");
    await expect(takeLink("main", {})).resolves.toEqual({ link: { target: { type: "chat", chatId: CHAT_ID } } });
    const report = { viewingChatId: CHAT_ID, runActiveInView: true, runtimeSlot: "qa", authGeneration: 3 };
    await expect(view("terminal", report)).rejects.toThrow("invalid request");
    await expect(view("main", { ...report, viewingChatId: "https://example.com" })).rejects.toThrow("invalid request");
    await expect(view("main", report)).resolves.toEqual({ ok: true });
    expect(setView).toHaveBeenCalledExactlyOnceWith(report);
  });
});
