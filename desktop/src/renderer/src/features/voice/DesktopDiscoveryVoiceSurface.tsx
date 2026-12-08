import { useMemo } from "react";
import { TicketedTalkSurface, type TicketedTalkOpen } from "@matrix-os/ui/voice";
import { useConnection } from "../../stores/connection";
import { createDesktopVoiceTransport } from "./desktop-voice-transport";

/** WS-14's voice surface for WS-12 Discover interviews on Electron Desktop (props match `registerDiscoveryVoiceSurface`). */
export default function DesktopDiscoveryVoiceSurface({ open, onConnected, onClose }: { open: TicketedTalkOpen; onConnected(): void; onClose(reason: "stopped" | "ended" | "failed", detail?: { unsentAnswer: string }): void }) {
  const api = useConnection((state) => state.api);
  const platformHost = useConnection((state) => state.platformHost);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const transport = useMemo(() => (api ? createDesktopVoiceTransport({ api, platformHost, runtimeSlot }) : null), [api, platformHost, runtimeSlot]);
  if (!transport) return null;
  return <TicketedTalkSurface open={open} onConnected={onConnected} onClose={onClose} transport={transport} surface="electron_desktop" />;
}
