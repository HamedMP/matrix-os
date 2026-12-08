"use client";

// The hover card for terminal addresses in this Terminal app's output (spec 2772 S3):
// opens after 300 ms of hover, stays while the pointer moves onto it.
import { useState, type ReactElement, type RefObject } from "react";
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

export function TerminalAddressHoverLayer({ containerRef }: { containerRef: RefObject<HTMLElement | null> }): ReactElement | null {
  const intent = useHoverIntent<TerminalAddressHoverDetail>();
  const [now, setNow] = useState(() => Date.now());
  useTerminalAddressEvent<TerminalAddressHoverDetail>(containerRef, TERMINAL_ADDRESS_HOVER_EVENT, (detail) => {
    setNow(Date.now());
    intent.enter(detail);
  });
  useTerminalAddressEvent(containerRef, TERMINAL_ADDRESS_LEAVE_EVENT, () => intent.leave());
  useTerminalAddressEvent(containerRef, TERMINAL_ADDRESS_OPEN_EVENT, () => intent.close());
  const open = intent.open;
  if (!open || typeof document === "undefined") return null;
  return createPortal(
    <div
      className="ph-no-capture"
      style={{ position: "fixed", left: open.clientX, top: open.clientY + CARD_OFFSET_PX, zIndex: SHELL_Z_INDEX.popover }}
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
