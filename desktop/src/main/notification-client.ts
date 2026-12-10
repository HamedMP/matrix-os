import {
  DEFAULT_NOTIFICATION_PREFERENCES, NOTIFICATION_TEST_COPY, isNotificationAttended, MAX_NOTIFICATION_FRAME_BYTES, NOTIFICATION_HEARTBEAT_MS,
  NotificationPreferencesSchema, NotificationServerFrameSchema,
  type NotificationClientFrame, type NotificationPreferences, type NotificationView,
} from "@matrix-os/contracts";
import { z } from "zod/v4";
import type { DesktopNotificationSession, DesktopNotificationView } from "../shared/notification-ipc";

type Connection = DesktopNotificationSession & { origin: string; token: string };
type DesktopBanner = NotificationView | (typeof NOTIFICATION_TEST_COPY & { id: string; target: null; expiresAt?: undefined });
type Notice = {
  onShow(listener: () => void): void;
  onFailure(listener: () => void): void;
  onClick(listener: () => void): void;
  onClose(listener: () => void): void;
  show(): void;
  close(): void;
};
type Socket = Pick<WebSocket, "readyState" | "addEventListener" | "send" | "close">;
const LOCK_GRACE_MS = 60_000;
const PreferencesResponse = z.strictObject({ preferences: NotificationPreferencesSchema });

function runtimeUrl(path: string, session: Connection): URL {
  const url = new URL(path, session.origin);
  if (session.runtimeSlot !== "primary") url.searchParams.set("runtime", session.runtimeSlot);
  return url;
}

// Electron main uses Node's WebSocket, which also accepts Undici's header options.
// The global declaration is shared with the browser and only exposes subprotocols.
const NodeWebSocket = WebSocket as unknown as new (url: string, init: { headers: Record<string, string> }) => WebSocket;

export function createDesktopNotificationClient(options: {
  connection(): Connection | null;
  deviceId: string;
  appVersion: string;
  windowState(): { visible: boolean; focused: boolean };
  systemIdleSeconds(): number;
  isScreenLocked(): boolean;
  supported(): boolean;
  makeNotification(notification: DesktopBanner, sound: boolean): Notice;
  openTarget(target: NotificationView["target"], session: DesktopNotificationSession): void;
  setBadge(count: number): void;
  createSocket?: (url: string, token: string) => Socket;
  fetch?: typeof fetch;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const openSocket = options.createSocket ?? ((url, token) => new NodeWebSocket(url, { headers: { Authorization: `Bearer ${token}` } }));
  const request = options.fetch ?? fetch;
  let current: Connection | null = null;
  let socket: Socket | null = null;
  let ready = false, routed = false, disposed = false, suspended = false;
  let rendererBadge: number | undefined;
  let lockAt: number | null = null;
  let view: DesktopNotificationView | null = null;
  let lastFrame: NotificationClientFrame | null = null;
  let lastPresence = -Infinity;
  let prefs: Readonly<NotificationPreferences> = DEFAULT_NOTIFICATION_PREFERENCES;
  let preferencesRequest: AbortController | null = null;
  let refreshAfter = 0;
  let retryMs = 2_000;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let handshake: ReturnType<typeof setTimeout> | undefined;
  let poll: ReturnType<typeof setInterval> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let pendingPresence: ReturnType<typeof setTimeout> | undefined;
  // At most fifty OS notifications; close the oldest before accepting another.
  const notices = new Map<string, Notice>();

  function send(frame: NotificationClientFrame): boolean {
    if (!socket || socket.readyState !== 1) return false;
    try { socket.send(JSON.stringify(frame)); return true; }
    catch (error: unknown) {
      console.warn("[notifications] Socket send failed", error instanceof Error ? error.name : "UnknownError");
      return false;
    }
  }
  function readPresence() {
    const idleMs = Math.max(0, Math.min(86_400_000, Math.floor(options.systemIdleSeconds() * 1000)));
    // The idle API also covers a process started while the screen was locked.
    if (options.isScreenLocked()) lockAt ??= now() - Math.min(idleMs, LOCK_GRACE_MS);
    const window = options.windowState();
    const locked = suspended || (lockAt !== null && now() - lockAt >= LOCK_GRACE_MS);
    const visible = window.visible && lockAt === null && !suspended;
    const focused = visible && window.focused;
    const viewingChatId = visible ? view?.viewingChatId ?? null : null;
    const runActiveInView = viewingChatId !== null && view?.runActiveInView === true;
    const attended = isNotificationAttended({ idleMs, awayAfterSeconds: prefs.phone.awayAfterSeconds, visible, focused, runActiveInView, locked });
    return { type: "presence", attended, idleMs, visible, focused, locked, viewingChatId, runActiveInView } as const;
  }
  function reportPresence(force = false) {
    if (!ready) return;
    if (now() - lastPresence < 200) {
      pendingPresence ??= setTimeout(() => { pendingPresence = undefined; reportPresence(force); }, 200);
      return;
    }
    const next = readPresence();
    if (!force && lastFrame && JSON.stringify(lastFrame) === JSON.stringify(next)) return;
    if (send(next)) { lastFrame = next; lastPresence = now(); }
  }
  async function refreshPreferences() {
    const session = current;
    if (!session || preferencesRequest || now() < refreshAfter) return;
    refreshAfter = now() + 60_000;
    const cancellation = new AbortController();
    preferencesRequest = cancellation;
    try {
      const response = await request(runtimeUrl("/api/notifications/preferences", session), {
        headers: { Authorization: `Bearer ${session.token}` }, redirect: "error",
        signal: AbortSignal.any([cancellation.signal, AbortSignal.timeout(10_000)]),
      });
      if (!response.ok || current !== session) return;
      const next = PreferencesResponse.safeParse(await response.json());
      if (next.success && current === session) { prefs = next.data.preferences; reportPresence(); }
    } catch (error: unknown) {
      if (!cancellation.signal.aborted) console.warn("[notifications] Preferences unavailable", error instanceof Error ? error.name : "UnknownError");
    } finally { if (preferencesRequest === cancellation) preferencesRequest = null; }
  }
  function removeNotice(id: string) {
    const notice = notices.get(id);
    notices.delete(id);
    notice?.close();
  }
  function show(notification: DesktopBanner, attempt: Socket, session: Connection) {
    const { id, target } = notification;
    const ack = (outcome: "inline" | "displayed" | "unavailable") => {
      if (socket === attempt && current === session) send({ type: "ack", id, outcome });
    };
    if (notification.expiresAt && Date.parse(notification.expiresAt) <= now()) { ack("unavailable"); return; }
    const presence = readPresence();
    if (target?.type === "chat" && presence.attended && presence.focused && presence.viewingChatId === target.chatId) {
      ack("inline"); return;
    }
    if (!presence.attended || !options.supported()) { ack("unavailable"); return; }
    if (notices.has(id)) { ack("displayed"); return; }
    if (notices.size === 50) {
      const oldest = notices.keys().next().value;
      if (oldest) removeNotice(oldest);
    }
    try {
      const notice = options.makeNotification(notification, prefs.content.sound);
      notices.set(id, notice);
      notice.onShow(() => { if (notices.get(id) === notice) ack("displayed"); });
      notice.onFailure(() => {
        if (notices.get(id) !== notice) return;
        notices.delete(id);
        ack("unavailable");
      });
      notice.onClose(() => { if (notices.get(id) === notice) notices.delete(id); });
      if (target) notice.onClick(() => {
        if (current !== session || notices.get(id) !== notice) return;
        send({ type: "clicked", id });
        options.openTarget(target, { runtimeSlot: session.runtimeSlot, authGeneration: session.authGeneration });
        removeNotice(id);
      });
      notice.show();
    } catch (error: unknown) {
      console.warn("[notifications] Native banner unavailable", error instanceof Error ? error.name : "UnknownError");
      removeNotice(id);
      ack("unavailable");
    }
  }
  function clearSocket() {
    const previous = socket;
    socket = null;
    ready = false;
    const hadRouterBadge = routed;
    routed = false;
    if (hadRouterBadge && rendererBadge !== undefined) options.setBadge(rendererBadge);
    lastFrame = null;
    lastPresence = -Infinity;
    clearTimeout(handshake);
    clearInterval(poll);
    clearInterval(heartbeat);
    clearTimeout(pendingPresence);
    pendingPresence = undefined;
    previous?.close();
    for (const id of notices.keys()) removeNotice(id);
  }
  function scheduleRetry() {
    if (disposed || suspended || !current || retry) return;
    retry = setTimeout(() => {
      retry = undefined;
      const session = current;
      refreshConnection();
      if (current && current === session && !socket) connect();
    }, retryMs);
    retryMs = Math.min(retryMs * 2, 30_000);
  }
  function connect() {
    const session = current;
    if (!session || disposed || suspended || socket) return;
    const url = runtimeUrl("/ws/notifications", session);
    if (url.protocol !== "https:" && url.protocol !== "http:") return;
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    let attempt: Socket;
    try { attempt = openSocket(url.toString(), session.token); }
    catch (error: unknown) {
      console.warn("[notifications] Socket unavailable", error instanceof Error ? error.name : "UnknownError");
      scheduleRetry(); return;
    }
    socket = attempt;
    const isCurrent = () => socket === attempt && current === session;
    const lost = () => { if (isCurrent()) { clearSocket(); scheduleRetry(); } };
    handshake = setTimeout(lost, 10_000);
    attempt.addEventListener("close", lost);
    attempt.addEventListener("error", lost);
    attempt.addEventListener("open", () => {
      if (isCurrent()) send({ type: "hello", surface: "electron", deviceId: options.deviceId,
        appVersion: options.appVersion.slice(0, 40), permission: options.supported() ? "granted" : "denied" });
    });
    attempt.addEventListener("message", (event) => {
      if (!isCurrent() || typeof event.data !== "string" || Buffer.byteLength(event.data) > MAX_NOTIFICATION_FRAME_BYTES) return;
      let decoded: unknown;
      try { decoded = JSON.parse(event.data); }
      catch (error: unknown) {
        if (!(error instanceof SyntaxError)) throw error;
        return;
      }
      const parsed = NotificationServerFrameSchema.safeParse(decoded);
      if (!parsed.success) return;
      const frame = parsed.data;
      if (frame.type === "closing") { lost(); return; }
      if (frame.type === "ready" && !ready) {
        clearTimeout(handshake);
        ready = true;
        retryMs = 2_000;
        reportPresence(true);
        void refreshPreferences();
        poll = setInterval(reportPresence, 15_000);
        heartbeat = setInterval(() => {
          refreshConnection();
          if (!isCurrent()) return;
          reportPresence(true);
          void refreshPreferences();
        }, NOTIFICATION_HEARTBEAT_MS);
        return;
      }
      if (!ready) return;
      if (frame.type === "show") show(frame.notification, attempt, session);
      if (frame.type === "test") show({ ...NOTIFICATION_TEST_COPY, id: frame.id, target: null }, attempt, session);
      if (frame.type === "resolve") frame.ids.forEach(removeNotice);
      if (frame.type === "badge") { routed = true; options.setBadge(frame.count); }
    });
  }
  function refreshConnection() {
    if (disposed) return;
    const next = options.connection();
    const sameScope = next?.runtimeSlot === current?.runtimeSlot && next?.authGeneration === current?.authGeneration
      && next?.origin === current?.origin;
    if (sameScope && next?.token === current?.token) return;
    if (!sameScope) {
      rendererBadge = undefined;
      if (current) options.setBadge(0);
    }
    clearSocket();
    clearTimeout(retry);
    retry = undefined;
    preferencesRequest?.abort();
    preferencesRequest = null;
    prefs = DEFAULT_NOTIFICATION_PREFERENCES;
    refreshAfter = 0;
    retryMs = 2_000;
    view = null;
    current = next;
    connect();
  }
  return {
    refreshConnection,
    reportPresence,
    setView(next: DesktopNotificationView) {
      if (next.runtimeSlot !== current?.runtimeSlot || next.authGeneration !== current.authGeneration) return;
      view = next;
      reportPresence();
    },
    clearView() { view = null; reportPresence(); },
    setRendererBadge(count: number, session: DesktopNotificationSession) {
      if (session.runtimeSlot !== current?.runtimeSlot || session.authGeneration !== current.authGeneration) return;
      rendererBadge = count;
      if (!routed) options.setBadge(count);
    },
    lock() { lockAt ??= now(); reportPresence(); },
    unlock() { lockAt = null; reportPresence(); },
    suspend() { suspended = true; reportPresence(true); clearSocket(); },
    resume() { suspended = false; refreshConnection(); connect(); },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (current) options.setBadge(0);
      current = null;
      rendererBadge = undefined;
      clearTimeout(retry);
      preferencesRequest?.abort();
      clearSocket();
    },
  };
}
