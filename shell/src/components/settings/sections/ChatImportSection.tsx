"use client";
import { useMemo } from "react";
import { ChatImportPanel } from "@matrix-os/ui";
import { useGrowthEnabled } from "@matrix-os/ui/growth";
import { createLocalChatHttpTransport } from "@matrix-os/contracts/local-chat-import";
import { createFetchChatGptUploadTransport } from "@matrix-os/contracts/growth";
import { getGatewayUrl } from "@/lib/gateway";
export function ChatImportSection({ onOpenChat, studio = false }: {
    onOpenChat?: (chatId: string) => void;
    /** Studio Settings (Figma 3g.7): on the 720 column, no own title. */
    studio?: boolean;
}) {
    const gatewayUrl = getGatewayUrl();
    const sourcesV2 = useGrowthEnabled(gatewayUrl || window.location.origin);
    const transport = useMemo(() => createLocalChatHttpTransport({ baseUrl: gatewayUrl || window.location.origin, headers: () => ({}), credentials: "include" }), [gatewayUrl]);
    // Spec 2793 D2: ChatGPT exports upload straight to this computer's gateway.
    const chatgptUpload = useMemo(() => sourcesV2 ? createFetchChatGptUploadTransport({ baseUrl: gatewayUrl || window.location.origin, credentials: "include" }) : undefined, [gatewayUrl, sourcesV2]);
    return <div className={studio ? undefined : "p-6"}><ChatImportPanel key={gatewayUrl} transport={transport} sourcesV2={sourcesV2} chatgptUpload={chatgptUpload} hideTitle={studio} onOpenChat={onOpenChat ? (chatId) => onOpenChat(chatId) : undefined}/></div>;
}
