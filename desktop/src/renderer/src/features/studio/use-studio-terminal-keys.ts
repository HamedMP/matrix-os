import { useEffect, useEffectEvent } from "react";
import { create } from "zustand";
import { isMacPlatform } from "@matrix-os/ui/studio";

export type StudioTerminalKey = "rename" | "find" | "picker" | "hide";

export interface KeyLike { key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }

/**
 * The Herdr terminal keys Studio handles itself (spec 2706 "Shortcuts (macOS)"): F2 rename, Cmd+F find,
 * Cmd+P / Cmd+Shift+P picker, Cmd+Shift+W hide pane. Off macOS, Cmd+X is Ctrl+Shift+X, as in the Herdr keymap.
 */
export function studioTerminalKey(event: KeyLike, mac: boolean): StudioTerminalKey | null {
  if (event.key === "F2" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) return "rename";
  if (event.altKey) return null;
  const mod = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!mod) return null;
  const shift = event.shiftKey;
  if (event.code === "KeyP" && (mac || shift)) return "picker";
  if (event.code === "KeyF" && (mac ? !shift : shift)) return "find";
  if (event.code === "KeyW" && shift) return "hide";
  return null;
}

export interface StudioTerminalKeyRequests { tabId: string | null; rename: number; find: number }

/** Rename / find requests for one terminal tab; the keys and the row menu (L10.2 Rename) both raise them. */
export const useStudioTerminalRequests = create<StudioTerminalKeyRequests & { request: (tabId: string, key: "rename" | "find") => void }>()((set) => ({
  tabId: null, rename: 0, find: 0,
  request: (tabId, key) => set((current) => {
    const base = current.tabId === tabId ? current : { tabId, rename: 0, find: 0 };
    return { tabId, rename: base.rename, find: base.find, [key]: base[key] + 1 };
  }),
}));

/**
 * Listens in the capture phase, so the keys work while a terminal has focus. Rename and find are per-tab
 * request counters for the active terminal tab; picker and hide run at once.
 */
export function useStudioTerminalKeys(activeTerminalTabId: string | null, actions: { picker: () => void; hide: (tabId: string) => void }): StudioTerminalKeyRequests {
  const tabId = useStudioTerminalRequests((state) => state.tabId);
  const rename = useStudioTerminalRequests((state) => state.rename);
  const find = useStudioTerminalRequests((state) => state.find);
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const key = studioTerminalKey(event, isMacPlatform());
    if (!key || key === "rename") return; // F2 is dispatched by the Studio command registry.
    if (key === "picker") { event.preventDefault(); event.stopPropagation(); actions.picker(); return; }
    if (!activeTerminalTabId) return;
    event.preventDefault();
    event.stopPropagation();
    if (key === "hide") { actions.hide(activeTerminalTabId); return; }
    useStudioTerminalRequests.getState().request(activeTerminalTabId, key);
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener("keydown", listener, true);
    return () => window.removeEventListener("keydown", listener, true);
  }, []);
  return { tabId, rename, find };
}
