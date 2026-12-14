import { useSyncExternalStore } from "react";
import { z } from "zod";

import { appById, type MatrixApp } from "../apps/registry";
import { closeChatTab } from "../chat/tabs";

export const maxWindows = 24;
const storageKey = "mos.desktop.windows";
const titleBar = 36;
const visibleEdge = 96;
const cascade = 28;
const dockReserve = 80;

const WindowRecord = z.object({
  id: z.string().regex(/^win_[0-9a-z]{1,32}$/),
  appId: z.string().min(1).max(64),
  chatId: z.uuid().optional(),
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().min(240).max(4096),
  height: z.number().min(160).max(4096),
  minimized: z.boolean(),
  maximized: z.boolean().default(false),
});
export type WindowRecord = z.infer<typeof WindowRecord>;

const Stored = z.object({
  windows: z.array(WindowRecord).max(maxWindows),
  order: z.array(z.string()).max(maxWindows),
});
type Stored = z.infer<typeof Stored>;

export type Area = { readonly width: number; readonly height: number };

const empty: Stored = { windows: [], order: [] };
const listeners = new Set<() => void>();
const fresh = new Set<string>();

const read = (): Stored => {
  try {
    const parsed = Stored.safeParse(JSON.parse(window.localStorage.getItem(storageKey) ?? "null"));
    if (!parsed.success) return empty;
    const ids = new Set(parsed.data.windows.map((record) => record.id));
    const order = parsed.data.order.filter((id) => ids.has(id));
    const missing = parsed.data.windows.filter((record) => !order.includes(record.id)).map((record) => record.id);
    return { windows: parsed.data.windows, order: [...missing, ...order] };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return empty;
  }
};

let state = read();
let area: Area = { width: 1280, height: 800 };

const publish = (next: Stored) => {
  state = next;
  window.localStorage.setItem(storageKey, JSON.stringify(next));
  for (const listener of listeners) listener();
};

const raise = (order: readonly string[], id: string) => [...order.filter((entry) => entry !== id), id];

const update = (id: string, change: Partial<WindowRecord>) =>
  state.windows.map((record) => (record.id === id ? { ...record, ...change } : record));

export const clampPosition = (record: Pick<WindowRecord, "width">, x: number, y: number, bounds: Area) => ({
  x: Math.round(Math.min(Math.max(x, visibleEdge - record.width), bounds.width - visibleEdge)),
  y: Math.round(Math.min(Math.max(y, 0), bounds.height - titleBar)),
});

export const setDesktopArea = (next: Area) => {
  area = next;
};

export const consumeFresh = (id: string) => fresh.delete(id);

export const topWindowId = (snapshot: Stored = state) => {
  const visible = new Set(snapshot.windows.filter((record) => !record.minimized).map((record) => record.id));
  return snapshot.order.findLast((id) => visible.has(id));
};

export const focusWindow = (id: string) => {
  if (state.order.at(-1) === id) return;
  publish({ ...state, order: raise(state.order, id) });
};

export const restoreWindow = (id: string) => {
  const record = state.windows.find((candidate) => candidate.id === id);
  if (!record) return;
  if (record.minimized) fresh.add(id);
  publish({ windows: update(id, { minimized: false }), order: raise(state.order, id) });
};

export const minimizeWindow = (id: string) => publish({ ...state, windows: update(id, { minimized: true }) });

export const moveWindow = (id: string, x: number, y: number) =>
  publish({ ...state, windows: update(id, { x, y, maximized: false }) });

export const toggleZoom = (id: string) => {
  const record = state.windows.find((candidate) => candidate.id === id);
  if (!record) return;
  publish({ windows: update(id, { maximized: !record.maximized }), order: raise(state.order, id) });
};

export const zoomedFrame = (bounds: Area) => ({
  x: 0,
  y: 0,
  width: bounds.width,
  height: Math.max(160, bounds.height - dockReserve),
});

export const closeWindow = (id: string) => {
  const record = state.windows.find((candidate) => candidate.id === id);
  if (!record) return;
  publish({
    windows: state.windows.filter((candidate) => candidate.id !== id),
    order: state.order.filter((entry) => entry !== id),
  });
  appById(record.appId)?.onClose?.(id);
  if (record.chatId) closeChatTab(record.chatId);
};

export const closeTopWindow = () => {
  const id = topWindowId();
  if (id) closeWindow(id);
};

const newId = () => `win_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;

export const openApp = (app: MatrixApp, chatId?: string) => {
  const siblings = state.windows.filter((record) => record.appId === app.id);
  const existing = chatId
    ? siblings.find((record) => record.chatId === chatId)
    : app.instances === "single"
      ? siblings.at(-1)
      : undefined;
  if (existing) {
    restoreWindow(existing.id);
    return true;
  }
  if (state.windows.length >= maxWindows) return false;
  const width = Math.min(app.size.width, Math.max(240, area.width - 32));
  const height = Math.min(app.size.height, Math.max(160, area.height - 32));
  const top = state.windows.find((record) => record.id === topWindowId());
  const start = top
    ? { x: top.x + cascade, y: top.y + cascade }
    : { x: (area.width - width) / 2, y: Math.max(cascade, (area.height - height) / 3) };
  const wraps = start.x + width > area.width || start.y + height > area.height;
  const position = clampPosition({ width }, wraps ? cascade * 5 : start.x, wraps ? cascade : start.y, area);
  const id = newId();
  fresh.add(id);
  publish({
    windows: [
      ...state.windows,
      { id, appId: app.id, chatId, width, height, minimized: false, maximized: false, ...position },
    ],
    order: [...state.order, id],
  });
  app.onOpen?.(
    id,
    siblings.map((record) => record.id),
  );
  return true;
};

export const launchApp = (app: MatrixApp, onEmpty: () => void = () => openApp(app)) => {
  const windows = state.windows.filter((record) => record.appId === app.id);
  const ranked = state.order.filter((id) => windows.some((record) => record.id === id));
  const visible = ranked.findLast((id) => windows.some((record) => record.id === id && !record.minimized));
  const target = visible ?? ranked.at(-1);
  if (!target) return onEmpty();
  restoreWindow(target);
  return true;
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useWindows = () => useSyncExternalStore(subscribe, () => state);
