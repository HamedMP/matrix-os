"use client";

import { useMemo } from "react";
import { StudioChatDefaults, type Ws5ChatRequest } from "@matrix-os/ui";
import { useChatContext } from "@/stores/chat-context";
import { useChatDefaultsIdentity, useHostedSettingsSession, type SettingsSession } from "./chat-defaults-session";
import { useWebStudioV2Chat } from "../../chat/use-web-studio-v2-chat";
import { webWs5Request } from "../../chat/web-ws5-chat-client";
import { SettingsComputerBoundary, useSettingsComputer } from "./SettingsComputerBoundary";

export default function WebChatDefaults() {
  const enabled = useWebStudioV2Chat();
  const identity = useChatDefaultsIdentity();
  if (enabled !== true) return null;
  return identity ? <SettingsComputerBoundary><HostedDefaults {...identity} /></SettingsComputerBoundary> : <Defaults session={null} />;
}

function HostedDefaults(identity: Parameters<typeof useHostedSettingsSession>[0]) {
  const session = useHostedSettingsSession(identity);
  return <Defaults session={session} />;
}

function Defaults({ session }: { session: SettingsSession | null }) {
  const { gatewayUrl: chatGateway, authorityKey, isCurrentAuthority } = useChatContext() ?? {};
  const computer = useSettingsComputer();
  const gatewayUrl = computer?.gatewayUrl ?? chatGateway;
  const request = useMemo<Ws5ChatRequest | null>(() => {
    if (!gatewayUrl || !isCurrentAuthority || typeof window === "undefined" || new URL(gatewayUrl).origin !== window.location.origin) return null;
    const current = () => isCurrentAuthority() && (!session || session.isCurrent());
    const fetchForSession: typeof fetch = async (input, init) => {
      const headers = new Headers(init?.headers);
      if (session) headers.set("Authorization", `Bearer ${await session.token()}`);
      if (!current()) throw new Error("Chat settings authority changed");
      return fetch(input, {
        ...init, headers, credentials: "same-origin", redirect: "error",
        signal: init?.signal ?? AbortSignal.timeout(10_000),
      });
    };
    return async (path, method, body) => {
      if (!current()) throw new Error("Chat settings authority changed");
      if (method !== "GET") await computer?.verify();
      if (!current()) throw new Error("Chat settings authority changed");
      const result = await webWs5Request(fetchForSession, gatewayUrl)(path, method, body);
      if (!current()) throw new Error("Chat settings authority changed");
      return result;
    };
  }, [gatewayUrl, isCurrentAuthority, session, computer]);
  return request && (!session || session.isCurrent())
    ? <StudioChatDefaults key={JSON.stringify([gatewayUrl, authorityKey, session?.key])} request={request} /> : null;
}
