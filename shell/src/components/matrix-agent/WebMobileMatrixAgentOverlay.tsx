"use client";

import { useChatContext } from "@/stores/chat-context";
import { ShellMobileMatrixAgent } from "./ShellMobileMatrixAgent";

/**
 * WS-14's entry in WS-17's Web Mobile Studio overlay slot (`WEB_MOBILE_OVERLAYS`):
 * the rabbit button above the tab bar, the agent sheet and hold-to-talk.
 * Props match `WebMobileOverlayProps`; renders nothing while studio_v2_voice is off.
 */
export function WebMobileMatrixAgentOverlay({ openChat, tabBarHeightPx }: { openChat: () => void; tabBarHeightPx: number }) {
  const chat = useChatContext();
  return <ShellMobileMatrixAgent chat={chat} openChat={openChat} bottomClearancePx={tabBarHeightPx} />;
}
