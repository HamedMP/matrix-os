"use client";

import { useLayoutEffect } from "react";
import type { ChatState } from "@/hooks/useChatState";
import { getGatewayUrl } from "@/lib/gateway";
import { useChatDefaultsIdentity, useHostedSettingsSession } from "../settings/sections/chat-defaults-session";
import { registerWebRabbitCreationHost } from "./new-rabbit-chat";

export function WebRabbitCreationHost({ chat }: { chat?: ChatState | null }) {
  const identity = useChatDefaultsIdentity();
  return identity?.userId && identity.sessionId && chat ? <OwnerRabbitCreationHost chat={chat} identity={identity} /> : null;
}

function OwnerRabbitCreationHost({ chat, identity }: { chat: ChatState; identity: Parameters<typeof useHostedSettingsSession>[0] }) {
  const session = useHostedSettingsSession(identity);
  const { agentClient: client, authorityKey, gatewayUrl, isCurrentAuthority } = chat;
  const personalChat = !chat.collaborationView;
  useLayoutEffect(() => {
    if (!client?.setupChat || !authorityKey || !personalChat) return;
    return registerWebRabbitCreationHost({ client, authorityKey, isCurrent: () => (
      session.isCurrent() && isCurrentAuthority?.() === true && gatewayUrl === getGatewayUrl()
    ) });
  }, [session, client, authorityKey, gatewayUrl, isCurrentAuthority, personalChat]);
  return null;
}
