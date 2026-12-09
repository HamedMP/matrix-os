/**
 * XP Classic's window layout (spec 2773 V10, B3): which chats and terminals are
 * open as windows, where, and which is on top. Items are referenced by id only,
 * so XP Classic shows the same chats and terminals as Studio. The layout is the
 * view's own `views.state` document.
 */
export type XpItemRef =
  | { kind: "chat"; id: string }
  | { kind: "terminal"; id: string; workspaceId: string };

export type WindowBounds = { x: number; y: number; w: number; h: number };
export interface XpWindow extends WindowBounds { key: string; ref: XpItemRef; minimized: boolean; maximized?: boolean }
/** `windows` is in z-order (last on top); `opened` is first-open order, for the taskbar. */
export interface XpLayout { version: 1; windows: XpWindow[]; opened: string[]; focused: string | null }

export const MAX_XP_WINDOWS = 32;
const MAX_COORD = 10_000;
const ID = /^[A-Za-z0-9_.:-]{1,128}$/;

export const keyOf = (ref: XpItemRef) => `${ref.kind}:${ref.id}`;
export const emptyLayout = (): XpLayout => ({ version: 1, windows: [], opened: [], focused: null });

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(value)));

/** Opens a window for the item, or brings its window to the front. */
export function openWindow(layout: XpLayout, ref: XpItemRef, initialBounds?: WindowBounds): XpLayout {
  const key = keyOf(ref);
  if (layout.windows.some((w) => w.key === key)) return focusWindow(layout, key);
  const offset = (layout.windows.length % 8) * 28;
  const bounds = initialBounds ?? { x: 80 + offset, y: 60 + offset, w: ref.kind === "terminal" ? 720 : 560, h: 440 };
  const next: XpWindow = { key, ref, ...bounds, minimized: false };
  // Past the cap the oldest window closes; it stays available from the Start menu.
  const windows = [...layout.windows, next].slice(-MAX_XP_WINDOWS);
  const kept = new Set(windows.map((w) => w.key));
  return { ...layout, windows, opened: [...layout.opened, key].filter((k) => kept.has(k)), focused: key };
}

/** Brings a window to the front, restoring it if minimized. */
export function focusWindow(layout: XpLayout, key: string): XpLayout {
  const target = layout.windows.find((w) => w.key === key);
  if (!target) return layout;
  return { ...layout, windows: [...layout.windows.filter((w) => w.key !== key), { ...target, minimized: false }], focused: key };
}

export function toggleMaximizeWindow(layout: XpLayout, key: string): XpLayout {
  const focused = focusWindow(layout, key);
  return { ...focused, windows: focused.windows.map(w => w.key === key ? { ...w, maximized: !w.maximized } : w) };
}

export function minimizeWindow(layout: XpLayout, key: string): XpLayout {
  const windows = layout.windows.map((w) => w.key === key ? { ...w, minimized: true } : w);
  const visible = windows.filter((w) => !w.minimized);
  return { ...layout, windows, focused: layout.focused === key ? visible.at(-1)?.key ?? null : layout.focused };
}

export function closeWindow(layout: XpLayout, key: string): XpLayout {
  const windows = layout.windows.filter((w) => w.key !== key);
  const visible = windows.filter((w) => !w.minimized);
  return { ...layout, windows, opened: layout.opened.filter((k) => k !== key), focused: layout.focused === key ? visible.at(-1)?.key ?? null : layout.focused };
}

export function moveWindow(layout: XpLayout, key: string, to: { x: number; y: number }): XpLayout {
  return { ...layout, windows: layout.windows.map((w) => w.key === key ? { ...w, x: clamp(to.x, 0, MAX_COORD), y: clamp(to.y, 0, MAX_COORD) } : w) };
}

/** Taskbar buttons, in the order the windows were first opened (focus never reorders them). */
export function taskbarItems(layout: XpLayout): { key: string; ref: XpItemRef; active: boolean; minimized: boolean }[] {
  const byKey = new Map(layout.windows.map((w) => [w.key, w]));
  return layout.opened.flatMap((key) => {
    const w = byKey.get(key);
    return w ? [{ key, ref: w.ref, active: layout.focused === key && !w.minimized, minimized: w.minimized }] : [];
  });
}

function parseRef(value: unknown): XpItemRef | null {
  if (!value || typeof value !== "object") return null;
  const ref = value as Record<string, unknown>;
  if (typeof ref.id !== "string" || !ID.test(ref.id)) return null;
  if (ref.kind === "chat") return { kind: "chat", id: ref.id };
  if (ref.kind === "terminal" && typeof ref.workspaceId === "string" && ID.test(ref.workspaceId)) return { kind: "terminal", id: ref.id, workspaceId: ref.workspaceId };
  return null;
}

const num = (value: unknown, fallback: number, min: number, max: number) => typeof value === "number" && Number.isFinite(value) ? clamp(value, min, max) : fallback;

/** A saved `views.state` document as a layout; anything malformed is dropped, never thrown. */
export function parseLayout(document: unknown): XpLayout {
  if (!document || typeof document !== "object") return emptyLayout();
  const raw = (document as { windows?: unknown }).windows;
  if (!Array.isArray(raw)) return emptyLayout();
  const windows: XpWindow[] = [];
  const seen = new Set<string>();
  for (const entry of raw.slice(-MAX_XP_WINDOWS)) {
    const ref = parseRef((entry as { ref?: unknown } | null)?.ref);
    if (!ref || seen.has(keyOf(ref))) continue;
    seen.add(keyOf(ref));
    const w = entry as Record<string, unknown>;
    windows.push({
      key: keyOf(ref), ref,
      x: num(w.x, 80, 0, MAX_COORD), y: num(w.y, 60, 0, MAX_COORD), w: num(w.w, 560, 240, 4_000), h: num(w.h, 440, 160, 4_000),
      minimized: w.minimized === true,
      ...(w.maximized === true ? { maximized: true } : {}),
    });
  }
  const focusedRaw = (document as { focused?: unknown }).focused;
  const focused = typeof focusedRaw === "string" && seen.has(focusedRaw) ? focusedRaw : windows.filter((w) => !w.minimized).at(-1)?.key ?? null;
  const openedRaw = (document as { opened?: unknown }).opened;
  const listed = Array.isArray(openedRaw) ? openedRaw.filter((k): k is string => typeof k === "string" && seen.has(k)) : [];
  const opened = [...new Set([...listed, ...windows.map((w) => w.key)])];
  return { version: 1, windows, opened, focused };
}
