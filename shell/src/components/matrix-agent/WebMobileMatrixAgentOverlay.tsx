"use client";

import { useChatContext } from "@/stores/chat-context";
import { ShellMobileMatrixAgent } from "./ShellMobileMatrixAgent";

/** Web Mobile Studio mounts the agent sheet across tabs for explicit open actions. */
export function WebMobileMatrixAgentOverlay({ openChat }: { openChat: () => void }) {
  const chat = useChatContext();
  return <ShellMobileMatrixAgent chat={chat} openChat={openChat} showFloatingRabbit={false} />;
}
