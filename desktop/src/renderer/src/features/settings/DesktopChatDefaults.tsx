import { useMemo } from "react";
import { StudioChatDefaults, type Ws5ChatRequest } from "@matrix-os/ui";
import type { ApiClient } from "../../lib/api";
import { desktopWs5Request } from "../chat/use-desktop-chat-branching";
import { useDesktopStudioV2Chat } from "../chat/use-desktop-studio-v2-chat";

export default function DesktopChatDefaults({ api, authGeneration, runtimeSlot, isIdentityCurrent }: {
  api: ApiClient; authGeneration: number; runtimeSlot: string; isIdentityCurrent: () => boolean;
}) {
  const enabled = useDesktopStudioV2Chat();
  const request = useMemo<Ws5ChatRequest>(() => {
    const send = desktopWs5Request(api.forSession({ authGeneration, runtimeSlot }));
    return (path, method, body) => {
      if (!isIdentityCurrent()) return Promise.reject(new Error("Settings computer changed"));
      return send(path, method, body);
    };
  }, [api, authGeneration, runtimeSlot, isIdentityCurrent]);
  return enabled === true ? <StudioChatDefaults request={request} /> : null;
}
