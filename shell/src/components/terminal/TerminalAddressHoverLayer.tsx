"use client";

// The hover card for terminal addresses in this Terminal app's output (spec 2772 S3):
// opens after 300 ms of hover, stays while the pointer moves onto it.
import { useLayoutEffect, useRef, useState, type ReactElement, type RefObject } from "react";
import { createPortal } from "react-dom";
import { AddressHoverCard, useHoverIntent } from "@matrix-os/ui/terminal-search";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import {
  TERMINAL_ADDRESS_HOVER_EVENT,
  TERMINAL_ADDRESS_LEAVE_EVENT,
  TERMINAL_ADDRESS_OPEN_EVENT,
  useTerminalAddressEvent,
  type TerminalAddressHoverDetail,
} from "./terminal-address-links";

/** Until WS-3's computer directory names computers, the one serving this shell. */
export const LOCAL_COMPUTER_LABEL = "This computer";
const CARD_OFFSET_PX = 14;
const VIEWPORT_MARGIN_PX = 8;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/**
 * Below and right of the pointer when it fits; above when it would run off the
 * bottom; shifted left (never past the margin) when it would run off the right.
 * Same viewport clamp as the terminal's link context menu.
 */
function placeAddressCard(
  point: { x: number; y: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
): { left: number; top: number } {
  const below = point.y + CARD_OFFSET_PX;
  const above = point.y - CARD_OFFSET_PX - size.height;
  const fitsBelow = below + size.height <= viewport.height - VIEWPORT_MARGIN_PX;
  const top = fitsBelow || above < VIEWPORT_MARGIN_PX ? below : above;
  return {
    left: clamp(point.x, VIEWPORT_MARGIN_PX, viewport.width - VIEWPORT_MARGIN_PX - size.width),
    top: clamp(top, VIEWPORT_MARGIN_PX, viewport.height - VIEWPORT_MARGIN_PX - size.height),
  };
}

export function TerminalAddressHoverLayer({ containerRef }: { containerRef: RefObject<HTMLElement | null> }): ReactElement | null {
  const intent = useHoverIntent<TerminalAddressHoverDetail>();
  const [now, setNow] = useState(() => Date.now());
  const cardRef = useRef<HTMLDivElement>(null);
  const open = intent.open;
  // Measured before paint, so the card never shows off screen first.
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!open || !card) return;
    const rect = card.getBoundingClientRect();
    const place = placeAddressCard(
      { x: open.clientX, y: open.clientY },
      { width: rect.width, height: rect.height },
      { width: window.innerWidth, height: window.innerHeight },
    );
    card.style.left = `${place.left}px`;
    card.style.top = `${place.top}px`;
  }, [open]);
  useTerminalAddressEvent<TerminalAddressHoverDetail>(containerRef, TERMINAL_ADDRESS_HOVER_EVENT, (detail) => {
    setNow(Date.now());
    intent.enter(detail);
  });
  useTerminalAddressEvent(containerRef, TERMINAL_ADDRESS_LEAVE_EVENT, () => intent.leave());
  useTerminalAddressEvent(containerRef, TERMINAL_ADDRESS_OPEN_EVENT, () => intent.close());
  if (!open || typeof document === "undefined") return null;
  return createPortal(
    <div
      ref={cardRef}
      className="ph-no-capture"
      // left/top are set by the layout effect; the max sizes keep a card larger than the window scrollable.
      style={{
        position: "fixed",
        zIndex: SHELL_Z_INDEX.popover,
        maxWidth: `calc(100vw - ${VIEWPORT_MARGIN_PX * 2}px)`,
        maxHeight: `calc(100vh - ${VIEWPORT_MARGIN_PX * 2}px)`,
        overflow: "auto",
      }}
      data-testid="terminal-address-hover-card"
    >
      <AddressHoverCard
        target={{
          address: open.address,
          name: open.entry.name,
          status: open.entry.status,
          statusAt: open.entry.statusAt,
          cwd: open.entry.cwd,
          machine: LOCAL_COMPUTER_LABEL,
        }}
        now={now}
        onPointerEnter={intent.keep}
        onPointerLeave={intent.leave}
      />
    </div>,
    document.body,
  );
}
