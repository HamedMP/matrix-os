"use client";

/**
 * Safe mode (spec 2797 → Protected core, Recovery). It loads the owner's
 * space with the Matrix default theme, the default composer and no
 * owner-made blocks, so a broken block or an unreadable theme can always be
 * fixed by talking. Nothing in a space or a view can turn it off or hide its
 * ways in: a fixed shortcut, a long press on the orb, and the system button's
 * menu. It lasts until the owner leaves it; it changes nothing that is saved.
 */
import { useEffect, useRef } from "react";
import { create } from "zustand";
import { ShieldIcon } from "../../lib/hugeicons";
import { isSafeModeShortcut } from "./safe-mode";

const LONG_PRESS_MS = 700;

interface SafeModeState {
  active: boolean;
  setActive(active: boolean): void;
  toggle(): void;
}

export const useSafeMode = create<SafeModeState>((set) => ({
  active: false,
  setActive: (active) => set({ active }),
  toggle: () => set((state) => ({ active: !state.active })),
}));

/** Listens before anything on the page can stop the key, focus in a field or a view included. */
export function useSafeModeShortcut(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isSafeModeShortcut(event)) return;
      event.preventDefault();
      useSafeMode.getState().toggle();
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, []);
}

/** Pointer handlers that call `onLongPress` after a held press; a move, release or cancel stops it. */
export function useLongPress(onLongPress: () => void, ms = LONG_PRESS_MS) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fired = useRef(false);
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => cancel, []);
  return {
    onPointerDown() {
      cancel();
      fired.current = false;
      timer.current = setTimeout(() => {
        timer.current = null;
        fired.current = true;
        onLongPress();
      }, ms);
    },
    onPointerUp: cancel,
    onPointerLeave: cancel,
    onPointerCancel: cancel,
    /** True once when the press that just ended was a long press, so its click is ignored. */
    consumed(): boolean {
      const was = fired.current;
      fired.current = false;
      return was;
    },
  };
}

/** Host-drawn: says safe mode is on and how to leave it. */
export function SafeModeBanner() {
  const active = useSafeMode((state) => state.active);
  const setActive = useSafeMode((state) => state.setActive);
  if (!active) return null;
  return (
    <div role="status" className="bb-safe" data-host-surface="safe-mode">
      <ShieldIcon size={16} aria-hidden />
      <span>Safe mode: default theme and composer, your own blocks are off.</span>
      <button type="button" className="bb-toast-action" data-primary="" onClick={() => setActive(false)}>Leave safe mode</button>
    </div>
  );
}
