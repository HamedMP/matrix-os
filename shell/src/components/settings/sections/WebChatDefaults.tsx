"use client";

import { useMemo } from "react";
import { StudioChatDefaults, type Ws5ChatRequest } from "@matrix-os/ui";
import { webProviderSettingsIdentityKey } from "@/lib/provider-settings-identity";
import { useShellAuthIdentity } from "@/lib/shell-auth-identity";
import { useWebStudioV2Chat } from "../../chat/use-web-studio-v2-chat";
import { webWs5Request } from "../../chat/web-ws5-chat-client";

export default function WebChatDefaults({ gateway, identity }: { gateway: string; identity: string }) {
  const enabled = useWebStudioV2Chat();
  const { isLoaded, userId, sessionId } = useShellAuthIdentity();
  const request = useMemo<Ws5ChatRequest>(() => {
    const send = webWs5Request(fetch, gateway);
    return (path, method, body) => {
      if (webProviderSettingsIdentityKey() !== identity) return Promise.reject(new Error("Settings computer changed"));
      return send(path, method, body);
    };
  }, [gateway, identity]);
  return enabled === true && isLoaded && userId
    ? <StudioChatDefaults key={JSON.stringify([identity, userId, sessionId])} request={request} /> : null;
}
