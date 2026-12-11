import { useComputerBinding, type ComputerBinding } from "@matrix-os/ui/computers";
import { MessageSquare } from "lucide-react";
import { EmptyState } from "../../design/primitives";
import { useConnection } from "../../stores/connection";
import type { DesktopHostedComputerBinding } from "../settings/DesktopComputerBindingProvider";
import WorkTab from "../work/WorkTab";
import { WorkSurfaceRuntimeProvider } from "../work/WorkSurfaceRuntime";
import type { StudioChatRef } from "./studio-chat-ref";
import { BoundChatCatalogContext } from "./chat-provider-catalog";

function hasChatApi(binding: ComputerBinding): binding is DesktopHostedComputerBinding {
  return binding.kind === "hosted" && "chatApi" in binding && "chatCatalog" in binding && "authGeneration" in binding;
}

export function StudioBoundChatTab({ chat, tabId, title, active, visible }: {
  chat: StudioChatRef;
  tabId: string;
  title?: string;
  active: boolean;
  visible: boolean;
}) {
  const selection = useComputerBinding();
  const ownerId = useConnection((state) => state.userId);
  const slot = useConnection((state) => state.runtimeSlot);
  const authGeneration = useConnection((state) => state.authGeneration);
  const binding = selection.status === "bound" ? selection.binding : null;
  if (!binding || !hasChatApi(binding) || binding.signal.aborted || binding.computerId !== chat.computerId
    || binding.target.ownerId !== ownerId || binding.target.runtimeSlot !== slot || binding.authGeneration !== authGeneration) {
    return <EmptyState icon={<MessageSquare aria-hidden />} headline="Chat unavailable" description="Connect to the computer that owns this conversation to reopen it." />;
  }
  return (
    <BoundChatCatalogContext.Provider value={binding}>
      <WorkSurfaceRuntimeProvider key={binding.generation} active={visible} tabId={tabId} boundApi={binding.chatApi}>
        <WorkTab tabId={tabId} route="chat" active={active} visible={visible} initialChatId={chat.chatId}
          initialChatView="conversation" initialChatTitle={title} boundApi={binding.chatApi} />
      </WorkSurfaceRuntimeProvider>
    </BoundChatCatalogContext.Provider>
  );
}
