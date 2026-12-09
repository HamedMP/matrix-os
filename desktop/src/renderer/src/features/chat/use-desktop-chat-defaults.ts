import { useMemo } from "react";
import { createChatDefaultsClient, useChatDefaults } from "@matrix-os/ui";
import type { ChatDefaults } from "@matrix-os/contracts";
import { useConnection } from "../../stores/connection";
import { desktopProviderIdentityKey } from "../../lib/provider-settings-identity";
import { desktopWs5Request } from "./use-desktop-chat-branching";
import { useDesktopStudioV2Chat } from "./use-desktop-studio-v2-chat";

/**
 * The owner's Chat defaults on Electron Desktop, per signed-in runtime; null when `studio_v2_chat` is off or on error.
 * `draftKey` names the new-Chat draft on screen (null in a conversation); a fresh draft re-reads the owner's record.
 */
export function useDesktopChatDefaults(draftKey: string | null = null): ChatDefaults | null {
  const api = useConnection((state) => state.api);
  const identityKey = useConnection(desktopProviderIdentityKey);
  const enabled = useDesktopStudioV2Chat() === true;
  const client = useMemo(() => (api && enabled ? createChatDefaultsClient(desktopWs5Request(api)) : null), [api, enabled]);
  return useChatDefaults(client, enabled, identityKey, draftKey);
}
