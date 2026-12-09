import { create } from "zustand";

/** One notification stack for the whole shell (top right of the main card). */
export type NotificationTone = "info" | "success" | "warning" | "error";
export interface StudioNotification {
  id: string;
  tone: NotificationTone;
  title: string;
  body?: string;
  action?: { label: string; run(): void };
}
export type Notify = (notification: Omit<StudioNotification, "id"> & { id?: string }) => string;

const MAX_VISIBLE = 4;
const AUTO_DISMISS_MS = 5_000;
const MAX_TEXT = 160;
const timers = new Map<string, ReturnType<typeof setTimeout>>();

interface NotificationState {
  items: StudioNotification[];
  notify: Notify;
  dismiss(id: string): void;
}

let counter = 0;
export const useNotifications = create<NotificationState>((set, get) => ({
  items: [],
  notify(input) {
    const id = input.id ?? `n${++counter}`;
    const item: StudioNotification = {
      ...input,
      id,
      title: input.title.slice(0, MAX_TEXT),
      ...(input.body ? { body: input.body.slice(0, MAX_TEXT) } : {}),
    };
    // Same id replaces in place; the stack keeps the newest MAX_VISIBLE.
    const rest = get().items.filter((existing) => existing.id !== id);
    const items = [...rest, item].slice(-MAX_VISIBLE);
    for (const dropped of rest) if (!items.includes(dropped)) clearTimer(dropped.id);
    set({ items });
    clearTimer(id);
    if (item.tone !== "error" && !item.action) timers.set(id, setTimeout(() => get().dismiss(id), AUTO_DISMISS_MS));
    return id;
  },
  dismiss(id) {
    clearTimer(id);
    set({ items: get().items.filter((item) => item.id !== id) });
  },
}));

function clearTimer(id: string): void {
  const timer = timers.get(id);
  if (timer) clearTimeout(timer);
  timers.delete(id);
}

export const notify: Notify = (input) => useNotifications.getState().notify(input);
