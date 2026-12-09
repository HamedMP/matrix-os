import { useEffect, useEffectEvent, useState } from "react";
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

/**
 * Listens in the capture phase, so the keys work while a terminal has focus. Rename and find are per-tab
 * request counters for the active terminal tab; picker and hide run at once.
 */
export function useStudioTerminalKeys(activeTerminalTabId: string | null, actions: { picker: () => void; hide: (tabId: string) => void }): StudioTerminalKeyRequests {
  const [requests, setRequests] = useState<StudioTerminalKeyRequests>({ tabId: null, rename: 0, find: 0 });
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const key = studioTerminalKey(event, isMacPlatform());
    if (!key) return;
    if (key === "picker") { event.preventDefault(); event.stopPropagation(); actions.picker(); return; }
    if (!activeTerminalTabId) return;
    event.preventDefault();
    event.stopPropagation();
    if (key === "hide") { actions.hide(activeTerminalTabId); return; }
    setRequests((current) => {
      const base = current.tabId === activeTerminalTabId ? current : { tabId: activeTerminalTabId, rename: 0, find: 0 };
      return { ...base, [key]: base[key] + 1 };
    });
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener("keydown", listener, true);
    return () => window.removeEventListener("keydown", listener, true);
  }, []);
  return requests;
}
