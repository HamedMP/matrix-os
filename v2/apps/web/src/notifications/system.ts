import { SystemNotification } from "@mos/contracts";
import { useSyncExternalStore } from "react";

export type SystemAccess = "granted" | "ask" | "denied" | "unsupported";

const listeners = new Set<() => void>();
const clickTargets = new Map<string, () => void>();
const maxClickTargets = 20;

const isDesktop = () => window.matrixDesktop !== undefined;

const readAccess = (): SystemAccess => {
  if (isDesktop()) return "granted";
  if (typeof Notification === "undefined") return "unsupported";
  if (Notification.permission === "granted") return "granted";
  return Notification.permission === "denied" ? "denied" : "ask";
};

let access = readAccess();

const refresh = () => {
  const next = readAccess();
  if (next === access) return;
  access = next;
  for (const listener of listeners) listener();
};

export const requestSystemAccess = async () => {
  if (isDesktop() || typeof Notification === "undefined") return;
  await Notification.requestPermission();
  refresh();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  window.addEventListener("focus", refresh);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("focus", refresh);
  };
};

export const useSystemAccess = () => useSyncExternalStore(subscribe, () => access);

const remember = (tag: string, onClick: () => void) => {
  clickTargets.delete(tag);
  clickTargets.set(tag, onClick);
  for (const key of clickTargets.keys()) {
    if (clickTargets.size <= maxClickTargets) break;
    clickTargets.delete(key);
  }
};

export const listenForSystemClicks = () =>
  window.matrixDesktop?.onNotificationClick((tag) => {
    clickTargets.get(tag)?.();
    clickTargets.delete(tag);
  });

export const windowFocused = () => document.visibilityState === "visible" && document.hasFocus();

export const showSystemNotification = (input: SystemNotification, onClick: (() => void) | null) => {
  refresh();
  if (access !== "granted") return;
  const parsed = SystemNotification.safeParse(input);
  if (!parsed.success) return;
  const notification = parsed.data;
  if (onClick) remember(notification.tag, onClick);
  const desktop = window.matrixDesktop;
  if (desktop) {
    desktop.notify(notification);
    return;
  }
  const shown = new Notification(notification.title, { body: notification.body, tag: notification.tag, silent: true });
  shown.addEventListener("click", () => {
    window.focus();
    shown.close();
    clickTargets.get(notification.tag)?.();
    clickTargets.delete(notification.tag);
  });
};
