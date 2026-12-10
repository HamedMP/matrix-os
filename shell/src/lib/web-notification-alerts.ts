import { NotificationOpenPageSchema } from "@matrix-os/contracts";

const SHELL_BANNER_KIND = "matrix-shell-banner";
const SCOPE_STORAGE = "matrix:notifications-os-scope";
export const WEB_NOTIFICATION_SIGN_OUT = "matrix:notifications-sign-out";

export function claimWebNotificationScope(authority: string, freshBinding: string): string {
  try {
    const raw = sessionStorage.getItem(SCOPE_STORAGE);
    const previous: unknown = raw ? JSON.parse(raw) : null;
    if (previous && typeof previous === "object" && "binding" in previous
      && typeof previous.binding === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(previous.binding)) {
      if ("authority" in previous && previous.authority === authority) return previous.binding;
      void closeScopeBanners(previous.binding);
    }
    sessionStorage.setItem(SCOPE_STORAGE, JSON.stringify({ authority, binding: freshBinding }));
  } catch (error) {
    console.warn("[notifications] browser banner scope could not be saved:", (error as Error).name);
  }
  return freshBinding;
}

export function shellBannerData<T extends object>(data: T, bannerScope: string) {
  return { ...data, bannerKind: SHELL_BANNER_KIND, bannerScope };
}

export async function listDurableWebBanners(scope: string, limit: number): Promise<Notification[]> {
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    const notifications = await registration?.getNotifications();
    return (notifications ?? []).filter(({ data, tag }) => data?.bannerKind === SHELL_BANNER_KIND
      && data.bannerScope === scope && data.id === tag).slice(-limit);
  } catch (error) {
    console.warn("[notifications] browser banners could not be listed:", (error as Error).name);
    return [];
  }
}

export async function findClosedWebNotificationIds(
  gatewayUrl: string, runtime: { handle: string; runtimeSlot: string }, missing: Set<string>, requestSignal: AbortSignal,
): Promise<Set<string> | null> {
  const maxPages = 10;
  try {
    const query = new URLSearchParams({ state: "open", limit: "100" });
    const usedCursors = new Set<string>();
    for (let index = 0; index < maxPages && missing.size > 0 && !requestSignal.aborted; index++) {
      const response = await fetch(gatewayUrl + "/api/notifications?" + query, {
        cache: "no-store",
        signal: requestSignal,
      });
      if (!response.ok) return null;
      const parsed = NotificationOpenPageSchema.safeParse(await response.json());
      if (!parsed.success || requestSignal.aborted) return null;
      const { handle, runtimeSlot, notifications, nextCursor } = parsed.data;
      if (handle !== runtime.handle || runtimeSlot !== runtime.runtimeSlot) return null;
      for (const { id } of notifications) missing.delete(id);
      // A partial read can confirm an event is open, but only a complete read can confirm absence.
      if (nextCursor === null || missing.size === 0) return missing;
      if (usedCursors.has(nextCursor)) return null;
      usedCursors.add(nextCursor);
      query.set("cursor", nextCursor);
    }
    return null;
  } catch (error) {
    if (!requestSignal.aborted) console.warn("[notifications] could not reconcile browser alerts:", (error as Error).name);
    return null;
  }
}

export async function closeWebNotificationTag(id: string, scope: string, registration?: ServiceWorkerRegistration): Promise<void> {
  try {
    const current = registration ?? await navigator.serviceWorker?.getRegistration();
    const notifications = await current?.getNotifications({ tag: id });
    for (const notification of notifications ?? []) {
      if (notification.data?.bannerKind === SHELL_BANNER_KIND && notification.data.bannerScope === scope) notification.close();
    }
  } catch (error) {
    console.warn("[notifications] browser banner cleanup failed:", (error as Error).name);
  }
}

export async function closeScopeBanners(scope?: string): Promise<void> {
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    const notifications = await registration?.getNotifications();
    for (const notification of notifications ?? []) {
      if (notification.data?.bannerKind === SHELL_BANNER_KIND
        && (scope === undefined || notification.data.bannerScope === scope)) notification.close();
    }
  } catch (error) {
    console.warn("[notifications] browser banner cleanup failed:", (error as Error).name);
  }
}

export async function closeWebNotificationsForSignOut(): Promise<void> {
  window.dispatchEvent(new Event(WEB_NOTIFICATION_SIGN_OUT));
  let timer: number | undefined;
  try {
    await Promise.race([
      closeScopeBanners(),
      new Promise<void>(resolve => { timer = window.setTimeout(resolve, 1_000); }),
    ]);
  } finally {
    window.clearTimeout(timer);
  }
}
