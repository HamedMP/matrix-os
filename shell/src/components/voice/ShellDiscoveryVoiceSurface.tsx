"use client";

import { useState } from "react";
import { TicketedTalkSurface, type TicketedTalkOpen } from "@matrix-os/ui/voice";
import { createShellVoiceTransport } from "./shell-voice-transport";

/** WS-14's voice surface for WS-12 Discover interviews (props match `registerDiscoveryVoiceSurface`). */
export function ShellDiscoveryVoiceSurface({ open, onConnected, onClose, surface = "web_desktop" }: {
  open: TicketedTalkOpen; onConnected(): void; onClose(reason: "stopped" | "ended" | "failed", detail?: { unsentAnswer: string }): void;
  /** Web Mobile registers a wrapper that passes "web_mobile". */
  surface?: "web_desktop" | "web_canvas" | "web_mobile";
}) {
  const [transport] = useState(createShellVoiceTransport);
  return <TicketedTalkSurface open={open} onConnected={onConnected} onClose={onClose} transport={transport} surface={surface} />;
}
