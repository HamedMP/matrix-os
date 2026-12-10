import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  MAX_NOTIFICATION_FRAME_BYTES,
  MatrixComputerHandleSchema,
  MatrixComputerRuntimeSlotSchema,
  isNotificationAttended,
  NOTIFICATION_HEARTBEAT_MS,
  NOTIFICATION_TEST_COPY,
  NotificationPreferencesSchema,
  NotificationServerFrameSchema,
  type NotificationClientFrame,
  type NotificationView,
} from "@matrix-os/contracts";
import { z } from "zod/v4";
import { buildAuthenticatedWebSocketUrl } from "@/lib/websocket-auth";
import {
  claimWebNotificationScope, closeScopeBanners, closeWebNotificationTag,
  findClosedWebNotificationIds, listDurableWebBanners, shellBannerData, WEB_NOTIFICATION_SIGN_OUT,
} from "./web-notification-alerts";

export type NotificationChatView = { chatId: string; runActive: boolean } | null;
export type BrowserNotificationScope = { handle: string | null; runtimeSlot: string | null };

const PreferencesResponse = z.object({ preferences: NotificationPreferencesSchema }).strict();
const SystemInfoSchema = z.object({
  version: z.string().max(40),
  runtime: z.object({ handle: MatrixComputerHandleSchema.nullable(), runtimeSlot: MatrixComputerRuntimeSlotSchema }),
});

const DEVICE_STORAGE = "matrix:notifications-device";
const INPUT_THROTTLE_MS = 5_000;
const MIN_PRESENCE_INTERVAL_MS = 125;
const PREFERENCES_REFRESH_MS = 60_000;
const OPEN_TIMEOUT_MS = 5_000;
const MAX_RECONNECT_MS = 60_000;
const MAX_DISPLAYS = 50;
const MAX_IDLE_MS = 86_400_000;

function currentPermission(): NotificationPermission {
  return typeof Notification === "undefined" ? "default" : Notification.permission;
}

function newBrowserId(): string {
  return typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, "0")).join("");
}

function readDeviceId(replaced = false): string {
  const fresh = newBrowserId();
  try {
    const saved = sessionStorage.getItem(DEVICE_STORAGE);
    if (!replaced && saved && /^[A-Za-z0-9_-]{16,64}$/.test(saved)) return saved;
    sessionStorage.setItem(DEVICE_STORAGE, fresh);
  } catch (error) {
    console.warn("[notifications] browser device storage unavailable:", (error as Error).name);
  }
  return fresh;
}

async function supportsNotificationClicks(worker: ServiceWorker): Promise<boolean> {
  const channel = new MessageChannel();
  let timer: number | undefined;
  try {
    return await new Promise<boolean>((resolve) => {
      timer = window.setTimeout(() => resolve(false), 350);
      channel.port1.onmessage = event => resolve(event.data === true);
      worker.postMessage("matrix:notification-click-v1", [channel.port2]);
    });
  } catch (error) {
    console.warn("[notifications] worker capability check failed:", (error as Error).name);
    return false;
  } finally {
    window.clearTimeout(timer);
    channel.port1.close();
  }
}

function isFocusedAndVisible(): boolean {
  return document.visibilityState === "visible" && document.hasFocus();
}

export type BrowserNotification = NotificationView | (typeof NOTIFICATION_TEST_COPY & { id: string; target: null });
type Display = { durable: boolean; registration?: ServiceWorkerRegistration; outcome?: "inline" | "displayed" | "unavailable"; deadline?: number };
type ClientOptions = {
  gatewayUrl: string;
  authority: string;
  showCard: (notification: BrowserNotification, askPermission: boolean, onDisplayed?: () => void) => void;
  removeCard: (id: string) => void;
  updateBadge: (count: number) => void;
  canOpen: (gatewayUrl: string, target: NotificationView["target"], signal: AbortSignal) => Promise<boolean>;
};

export function startWebNotificationClient(options: ClientOptions) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let deviceId = readDeviceId();
  const displays = new Map<string, Display>();
  let socket: WebSocket | null = null;
  let ready = false;
  let paused = false;
  let connectionGeneration = 0;
  let reconnectDelay = 1_000;
  let reconnectTimer: number | undefined;
  let handshakeTimer: number | undefined;
  let presenceTimer: number | undefined;
  let lastPresence = -Infinity;
  let lastInput = isFocusedAndVisible() ? performance.now() : -Infinity;
  let view: NotificationChatView = null;
  let preferences = DEFAULT_NOTIFICATION_PREFERENCES;
  let permission = currentPermission();
  let appVersion = "";
  let scope: BrowserNotificationScope | null = null;
  let scopedGatewayUrl = options.gatewayUrl;
  let bannerScope: string | null = null;
  let runtimeIdentity: { handle: string; runtimeSlot: string } | null = null;
  let reconciliation: AbortController | undefined;

  function send(frame: NotificationClientFrame): void {
    if (!signal.aborted && socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(frame));
    }
  }

  function sendPresence(): void {
    if (!ready) return;
    if (currentPermission() !== permission) {
      permission = currentPermission();
      disconnect();
      void connect();
      return;
    }
    const now = performance.now();
    const idleMs = Math.min(MAX_IDLE_MS, Math.max(0, Math.floor(now - lastInput)));
    const visible = document.visibilityState === "visible";
    const focused = document.hasFocus();
    const runActiveInView = view?.runActive ?? false;
    send({
      type: "presence",
      idleMs, visible, focused, runActiveInView, viewingChatId: view?.chatId ?? null,
      attended: isNotificationAttended({ idleMs, awayAfterSeconds: preferences.phone.awayAfterSeconds, visible, focused, runActiveInView }),
    });
    lastPresence = now;
  }

  function schedulePresence(): void {
    if (!ready || presenceTimer !== undefined) return;
    const wait = MIN_PRESENCE_INTERVAL_MS - (performance.now() - lastPresence);
    if (wait <= 0) {
      sendPresence();
      return;
    }
    presenceTimer = window.setTimeout(() => {
      presenceTimer = undefined;
      sendPresence();
    }, wait);
  }

  function onInput(): void {
    const now = performance.now();
    if (now - lastInput < INPUT_THROTTLE_MS) return;
    lastInput = now;
    schedulePresence();
  }

  function forgetDisplay(id: string): Display | undefined {
    const display = displays.get(id);
    displays.delete(id);
    window.clearTimeout(display?.deadline);
    options.removeCard(id);
    return display;
  }

  function removeDisplay(id: string, resolved = false): void {
    const display = forgetDisplay(id);
    if (bannerScope && (display?.registration || resolved)) void closeWebNotificationTag(id, bannerScope, display?.registration);
  }

  async function reconcileDisplays(): Promise<void> {
    if (!runtimeIdentity || !bannerScope) return;
    const controller = new AbortController();
    reconciliation = controller;
    const requestSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(OPEN_TIMEOUT_MS)]);
    const snapshot = new Map([...displays].filter(([, display]) => display.durable && display.outcome === "displayed"));
    const banners = await listDurableWebBanners(bannerScope, MAX_DISPLAYS);
    if (requestSignal.aborted) return;
    const missing = new Set([...snapshot.keys(), ...banners.map(banner => banner.tag)]);
    if (!missing.size) return;
    const closed = await findClosedWebNotificationIds(scopedGatewayUrl, runtimeIdentity, missing, requestSignal);
    if (!closed || requestSignal.aborted) return;

    for (const id of closed) {
      // Preserve any replacement sent by the socket since reconciliation began.
      if (displays.get(id) !== snapshot.get(id)) continue;
      if (snapshot.has(id)) forgetDisplay(id);
      for (const banner of banners) {
        if (banner.tag === id) banner.close();
      }
    }
  }

  async function show(notification: BrowserNotification, connection: WebSocket): Promise<void> {
    const { id, target } = notification;
    const prior = displays.get(id);
    if (prior) {
      if (prior.outcome) send({ type: "ack", id, outcome: prior.outcome });
      return;
    }
    if (displays.size >= MAX_DISPLAYS) {
      const oldest = displays.keys().next().value;
      if (oldest) removeDisplay(oldest);
    }
    const display: Display = { durable: target !== null };
    displays.set(id, display);
    const isCurrent = () => !signal.aborted && socket === connection && ready
      && displays.get(id) === display && display.outcome === undefined;

    const ack = (outcome: NonNullable<Display["outcome"]>) => {
      if (!isCurrent()) return;
      display.outcome = outcome;
      send({ type: "ack", id, outcome });
    };
    if (target?.type === "chat" && target.chatId === view?.chatId && isFocusedAndVisible()) {
      ack("inline");
      return;
    }
    const displayScope = bannerScope;
    if (!scope || !displayScope) {
      ack("unavailable");
      return;
    }
    display.deadline = window.setTimeout(() => ack("unavailable"), 4_500);
    let waitingForCard = false;
    try {
      if (target?.type === "thread" && !(await options.canOpen(scopedGatewayUrl, target, signal))) {
        ack("unavailable");
        return;
      }
      if (permission === "granted" && navigator.serviceWorker && isCurrent()) {
        try {
          const registration = await navigator.serviceWorker.getRegistration();
          if (registration?.active && (!target || await supportsNotificationClicks(registration.active)) && isCurrent()) {
            await registration.showNotification(notification.title, {
              body: notification.body,
              tag: id,
              silent: !preferences.content.sound,
              data: shellBannerData(target ? { id, target, ...scope } : {}, displayScope),
            });
            if (!isCurrent()) {
              await closeWebNotificationTag(id, displayScope, registration);
              return;
            }
            display.registration = registration;
            ack("displayed");
            return;
          }
        } catch (error) {
          console.warn("[notifications] browser banner unavailable:", (error as Error).name);
        }
      }
      if (!isCurrent()) return;
      if (isFocusedAndVisible()) {
        const askPermission = typeof Notification !== "undefined" && permission === "default" && Boolean(navigator.serviceWorker);
        if (target) {
          options.showCard(notification, askPermission);
          ack("displayed");
        } else {
          waitingForCard = true;
          options.showCard(notification, askPermission, () => {
            window.clearTimeout(display.deadline);
            ack(isFocusedAndVisible() ? "displayed" : "unavailable");
          });
        }
      } else {
        ack("unavailable");
      }
    } finally {
      if (!waitingForCard) window.clearTimeout(display.deadline);
    }
  }

  async function refreshPreferences(): Promise<void> {
    try {
      const response = await fetch(scopedGatewayUrl + "/api/notifications/preferences", {
        signal: AbortSignal.any([signal, AbortSignal.timeout(OPEN_TIMEOUT_MS)]),
      });
      if (!response.ok) return;
      const parsed = PreferencesResponse.safeParse(await response.json());
      if (!signal.aborted && parsed.success) {
        preferences = parsed.data.preferences;
        schedulePresence();
      }
    } catch (error) {
      if (!signal.aborted) console.warn("[notifications] could not refresh preferences:", (error as Error).name);
    }
  }

  async function loadRuntime(isCurrent: () => boolean): Promise<void> {
    try {
      const response = await fetch(options.gatewayUrl + "/api/system/info", {
        signal: AbortSignal.any([signal, AbortSignal.timeout(OPEN_TIMEOUT_MS)]),
      });
      if (!response.ok) return;
      const parsed = SystemInfoSchema.safeParse(await response.json());
      if (!parsed.success || !isCurrent()) return;
      const { handle, runtimeSlot } = parsed.data.runtime;
      const gateway = new URL(options.gatewayUrl);
      const hosted = gateway.pathname.startsWith("/vm/")
        || gateway.hostname === "app.matrix-os.com" || gateway.hostname === "app.localhost";
      if (hosted && !handle) return;
      // An unqualified hosted upgrade may select a running sibling instead of primary.
      if (hosted && handle) scopedGatewayUrl = gateway.origin + "/vm/" + handle + "/~runtime/" + runtimeSlot;
      appVersion = parsed.data.version;
      runtimeIdentity = handle ? { handle, runtimeSlot } : null;
      bannerScope = claimWebNotificationScope(JSON.stringify([options.authority, handle, runtimeSlot]), newBrowserId());
      scope = hosted ? { handle, runtimeSlot } : { handle: null, runtimeSlot: null };
      void refreshPreferences();
    } catch (error) {
      if (!signal.aborted) console.warn("[notifications] could not verify the browser runtime:", (error as Error).name);
    }
  }

  function disconnect(clearDisplayed = false) {
    connectionGeneration++;
    reconciliation?.abort();
    reconciliation = undefined;
    const current = socket;
    socket = null;
    ready = false;
    window.clearTimeout(handshakeTimer);
    window.clearTimeout(presenceTimer);
    presenceTimer = undefined;
    current?.close();
    for (const [id, display] of displays) {
      if (clearDisplayed || !display.outcome) removeDisplay(id);
    }
    if (clearDisplayed) options.updateBadge(0);
  }

  function retry(): void {
    if (signal.aborted || paused || reconnectTimer !== undefined) return;
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = undefined;
      void connect();
    }, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, MAX_RECONNECT_MS);
  }

  async function connect(): Promise<void> {
    const generation = ++connectionGeneration;
    const isCurrent = () => !signal.aborted && !paused && connectionGeneration === generation;
    try {
      if (!scope) await loadRuntime(isCurrent);
      if (!isCurrent()) return;
      // Register presence only once delivery has a verified owner/runtime scope.
      if (!scope) {
        retry();
        return;
      }
      const url = await buildAuthenticatedWebSocketUrl("/ws/notifications", undefined, {
        requireToken: true, gatewayUrl: scopedGatewayUrl, signal,
      });
      if (!isCurrent()) return;
      const connection = new WebSocket(url);
      socket = connection;
      handshakeTimer = window.setTimeout(() => {
        if (socket !== connection) return;
        disconnect();
        retry();
      }, OPEN_TIMEOUT_MS);
      connection.addEventListener("open", () => {
        if (socket !== connection) return;
        permission = currentPermission();
        send({ type: "hello", surface: "web", deviceId, appVersion, permission });
      });
      connection.addEventListener("close", (event) => {
        if (socket !== connection) return;
        disconnect();
        if (event.code === 4009) deviceId = readDeviceId(true);
        retry();
      });
      connection.addEventListener("message", (event) => {
        if (socket !== connection || typeof event.data !== "string" || event.data.length > MAX_NOTIFICATION_FRAME_BYTES) return;
        let payload: unknown;
        try {
          payload = JSON.parse(event.data);
        } catch (error) {
          console.warn("[notifications] invalid browser socket frame:", (error as Error).name);
          return;
        }
        const parsed = NotificationServerFrameSchema.safeParse(payload);
        if (!parsed.success) return;
        const frame = parsed.data;
        if (frame.type === "ready") {
          if (ready) return;
          window.clearTimeout(handshakeTimer);
          reconnectDelay = 1_000;
          ready = true;
          void reconcileDisplays();
          sendPresence();
          return;
        }
        if (!ready) return;
        if (frame.type === "show") void show(frame.notification, connection);
        if (frame.type === "test") void show({ ...NOTIFICATION_TEST_COPY, id: frame.id, target: null }, connection);
        if (frame.type === "resolve") for (const id of frame.ids) removeDisplay(id, true);
        if (frame.type === "badge") options.updateBadge(frame.count);
      });
    } catch (error) {
      if (isCurrent()) {
        console.warn("[notifications] browser connection unavailable:", (error as Error).name);
        retry();
      }
    }
  }

  function stop() {
    if (signal.aborted) return;
    lifetime.abort();
    window.clearTimeout(reconnectTimer);
    window.clearInterval(heartbeat);
    window.clearInterval(preferenceTimer);
    disconnect(true);
  }

  window.addEventListener(WEB_NOTIFICATION_SIGN_OUT, stop, { signal });
  document.addEventListener("visibilitychange", schedulePresence, { signal });
  window.addEventListener("pagehide", () => {
    paused = true;
    window.clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
    disconnect();
  }, { signal });
  window.addEventListener("pageshow", event => {
    if (!event.persisted) return;
    paused = false;
    if (!socket) retry();
  }, { signal });
  window.addEventListener("focus", () => {
    if (lastInput === -Infinity) lastInput = performance.now();
    schedulePresence();
  }, { signal });
  window.addEventListener("blur", schedulePresence, { signal });
  window.addEventListener("pointerdown", onInput, { passive: true, signal });
  window.addEventListener("keydown", onInput, { signal });
  const heartbeat = window.setInterval(schedulePresence, NOTIFICATION_HEARTBEAT_MS);
  const preferenceTimer = window.setInterval(() => { if (ready) void refreshPreferences(); }, PREFERENCES_REFRESH_MS);
  void connect();

  return {
    scope: () => scope,
    dismiss: options.removeCard,
    refreshPermission: schedulePresence,
    setView(next: NotificationChatView) {
      if (view?.chatId === next?.chatId && view?.runActive === next?.runActive) return;
      view = next;
      schedulePresence();
    },
    stop,
    closeOwnedBanners: () => { if (bannerScope) void closeScopeBanners(bannerScope); },
  };
}
