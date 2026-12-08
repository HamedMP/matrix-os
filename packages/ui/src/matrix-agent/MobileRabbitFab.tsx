"use client";

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useMatrixAgent, useMatrixAgentStore } from "./matrix-agent-store.js";
import { rabbitAriaLabel } from "./rabbit-attention.js";
import { RabbitGlyph } from "./RabbitGlyph.js";
import { RabbitBadge } from "./RabbitBadge.js";

/** Press longer than this and the rabbit holds to talk instead of opening the sheet. */
export const HOLD_TO_TALK_MS = 350;

/**
 * Web Mobile rabbit (spec surface matrix, Q10): a fixed bottom-right button above the
 * dock and the home indicator. Tap opens the agent sheet; press and hold talks.
 */
export function MobileRabbitFab({ zIndex, onHoldStart, onHoldEnd, bottomClearancePx }: {
  zIndex: number; onHoldStart?: () => void; onHoldEnd?: () => void;
  /** Height of a bottom tab bar to stay above (before the safe area); the default clears the classic dock. */
  bottomClearancePx?: number;
}) {
  const store = useMatrixAgentStore();
  const attention = useMatrixAgent((snapshot) => snapshot.attention);
  const open = useMatrixAgent((snapshot) => snapshot.open);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holding = useRef(false);
  /** The finger that started the press; others are ignored until it lifts. */
  const pointer = useRef<number | null>(null);
  const holdEnd = useRef(onHoldEnd);
  useEffect(() => { holdEnd.current = onHoldEnd; }, [onHoldEnd]);
  // Leaving (unmount or the sheet opening) cancels a pending hold and ends an active one.
  useEffect(() => {
    if (!open) return;
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (holding.current) { holding.current = false; holdEnd.current?.(); }
  }, [open]);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
    if (holding.current) { holding.current = false; holdEnd.current?.(); }
  }, []);
  if (open || typeof document === "undefined") return null;
  const clear = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
  const endPointer = () => {
    pointer.current = null;
    clear();
    if (holding.current) { holding.current = false; onHoldEnd?.(); }
  };
  return createPortal(<button type="button" aria-label={rabbitAriaLabel(attention)} data-state={attention.state} data-testid="mobile-rabbit"
    className="matrix-agent-bubble matrix-agent-fab"
    style={{ zIndex, ...(bottomClearancePx !== undefined ? { bottom: `calc(env(safe-area-inset-bottom, 0px) + ${Math.max(0, Math.round(bottomClearancePx)) + 16}px)` } : {}) }}
    onContextMenu={(event) => event.preventDefault()}
    onPointerDown={(event) => {
      // Only the first finger counts: a second one never resets or orphans a hold.
      if (pointer.current !== null) return;
      pointer.current = event.pointerId;
      // Capture so a mouse released outside the rabbit still ends the hold.
      event.currentTarget.setPointerCapture?.(event.pointerId);
      clear();
      holding.current = false;
      if (onHoldStart) timer.current = setTimeout(() => { holding.current = true; onHoldStart(); }, HOLD_TO_TALK_MS);
    }}
    onPointerUp={(event) => {
      if (event.pointerId !== pointer.current) return;
      pointer.current = null;
      clear();
      if (holding.current) { holding.current = false; onHoldEnd?.(); return; }
      store.open({ surface: "overlay" });
    }}
    onPointerCancel={(event) => { if (event.pointerId === pointer.current) endPointer(); }}
    onLostPointerCapture={(event) => { if (event.pointerId === pointer.current) endPointer(); }}
    onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); store.open({ surface: "overlay" }); } }}
    // Screen readers activate with a bare click (detail 0); pointer taps were handled on release.
    onClick={(event) => { if (event.detail === 0) store.open({ surface: "overlay" }); }}>
    {attention.state === "working" ? <span aria-hidden="true" className="matrix-agent-ring" /> : null}
    <RabbitGlyph size={22} />
    <RabbitBadge />
  </button>, document.body);
}
