import { LocalChatImportDisplayError } from "@matrix-os/contracts/local-chat-import";
import { useMemo } from "react";
import { ChatImportPanel, type NativeChatImportAdapter } from "@matrix-os/ui";
import { useGrowthEnabled } from "@matrix-os/ui/growth";
import { invoke, onEvent } from "../../../lib/operator";
import { createSessionMatrixClient } from "../../../lib/matrix-client";
import { useConnection } from "../../../stores/connection";
import { useTabs } from "../../../stores/tabs";
import { createDesktopChatGptUploadTransport } from "./chatgpt-upload-transport";
export default function ChatImportSection() {
    const api = useConnection(state => state.api);
    const runtimeSlot = useConnection(state => state.runtimeSlot);
    const authGeneration = useConnection(state => state.authGeneration);
    const userId = useConnection(state => state.userId);
    const readAvailability = useMemo(() => {
        if (!api || !userId) return null;
        const client = createSessionMatrixClient(api, { runtimeSlot, authGeneration });
        return (signal: AbortSignal) => client.growth.availability.get({}, { signal });
    }, [api, userId, runtimeSlot, authGeneration]);
    const sourcesV2 = useGrowthEnabled(readAvailability);
    // Spec 2793 D2: ChatGPT exports upload to the connected computer through the desktop API client.
    const chatgptUpload = useMemo(() => sourcesV2 && api ? createDesktopChatGptUploadTransport(api) : undefined, [api, sourcesV2]);
    const native = useMemo<NativeChatImportAdapter>(() => {
        const session = { runtimeSlot, authGeneration };
        const pause = (discardSelections = false) => { void invoke("runtime:chat-import-pause", { ...session, discardSelections }).catch((error: unknown) => console.warn("Chat import stop unavailable", error instanceof Error ? error.name : "UnknownError")); };
        return { pause, async reserve(sourceKeys, signal) {
                signal.throwIfAborted(); const abort=()=>pause(); signal.addEventListener("abort",abort,{once:true});
                try {
                    const response=await invoke("runtime:chat-import-reserve",{...session,sourceKeys});signal.throwIfAborted();
                    if(!response.ok)throw new LocalChatImportDisplayError("Local conversations changed. Refresh the list and select them again.");
                }finally{signal.removeEventListener("abort",abort);}
            }, async release(selectionIds) {
                const response=await invoke("runtime:chat-import-release",{...session,selectionIds});
                if(!response.ok)throw new LocalChatImportDisplayError("Local conversations changed. Refresh the list and select them again.");
            }, async discover(signal) {
                signal.throwIfAborted(); const abort = () => pause(); signal.addEventListener("abort", abort, {once:true});
                try {
                    const response = await invoke("runtime:chat-import-discover", session); signal.throwIfAborted();
                    if(response.status === "error") throw new LocalChatImportDisplayError(response.message);
                    return response.status === "discovered" ? response : null;
                } finally { signal.removeEventListener("abort", abort); }
            }, async prepare(sourceKeys, signal) {
                signal.throwIfAborted(); const abort = () => pause(); signal.addEventListener("abort", abort, {once:true});
                try {
                    const response = await invoke("runtime:chat-import-prepare", {...session, sourceKeys});
                    if (signal.aborted && response.status === "selected-many" && response.selections.length > 0) {
                        // A stopped caller cannot receive these IDs to release them itself.
                        await invoke("runtime:chat-import-release", {
                            ...session, selectionIds: response.selections.map(selection => selection.selectionId),
                        }).catch((error: unknown) => console.warn("Chat import preview cleanup unavailable", error instanceof Error ? error.name : "UnknownError"));
                    }
                    signal.throwIfAborted();
                    if(response.status === "error") throw new LocalChatImportDisplayError(response.message);
                    return response.status === "selected-many" ? response : null;
                } finally { signal.removeEventListener("abort", abort); }
            }, async apply(selectionId, title, signal, progress) {
                signal.throwIfAborted();
                const abort = () => pause();
                signal.addEventListener("abort", abort, { once: true });
                const stop = onEvent("runtime:chat-import-progress", event => { if (event.selectionId === selectionId && event.runtimeSlot === runtimeSlot && event.authGeneration === authGeneration && !signal.aborted)
                    progress(event); });
                try {
                    const response = await invoke("runtime:chat-import-apply", { ...session, selectionId, title });
                    signal.throwIfAborted();
                    if (response.status === "error")
                        throw new LocalChatImportDisplayError(response.message);
                    return response.status === "imported" ? response : null;
                }
                finally {
                    stop();
                    signal.removeEventListener("abort", abort);
                }
            } };
    }, [runtimeSlot, authGeneration, userId]);
    if (!api)
        return <p>Connect to your Matrix computer to import a Chat.</p>;
    return <ChatImportPanel key={`${userId ?? "signed-out"}:${runtimeSlot}:${authGeneration}`} native={native} sourcesV2={sourcesV2} chatgptUpload={chatgptUpload} deviceLabel={navigator.platform.startsWith("Mac") ? "this Mac" : "this computer"} onOpenChat={(chatId, title) => useTabs.getState().openTab({ kind: "chat", title, chatId, chatView: "conversation", closable: false })}/>;
}
