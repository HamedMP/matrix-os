import { useMemo, useState } from "react";
import { ArchivedChatsPage } from "@matrix-os/ui";
import { createCanonicalChatClient } from "../../lib/canonical-chat-client";
import { useBoard } from "../../stores/board";
import { useConnection } from "../../stores/connection";
import { useTabs } from "../../stores/tabs";
import { activateStudioTab } from "../studio/studio-actions";
import { useWorkArchiveNavigation, useWorkSurfaceRuntime } from "../work/WorkSurfaceRuntime";
import { useDesktopArchiveStudio } from "./use-desktop-archive-studio";

/**
 * Figma L11.1 Archived for an Electron Studio tab (WS-3 mounts it in the `__archived__` surface). Same page and client
 * as the Work archive: the Work surface's canonical Chat client, or this window's own as WorkTab builds it, the
 * board's projects, keyed by owner, runtime and auth generation. Open after a restore opens the chat in a Chat tab.
 */
export function DesktopArchivedStudioPage({ kindFilter }: { kindFilter?: "all" | "chats" }) {
  const api = useConnection((state) => state.api);
  const userId = useConnection((state) => state.userId);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const authGeneration = useConnection((state) => state.authGeneration);
  const projects = useBoard((state) => state.projects);
  const hostedRuntime = useWorkSurfaceRuntime();
  const archive = useWorkArchiveNavigation();
  const [localVersion, setLocalVersion] = useState(0);
  const localClient = useMemo(() => !hostedRuntime && api
    ? createCanonicalChatClient(api, { sideChatSession: { authGeneration, runtimeSlot }, followUpSuggestions: true }) : null,
  [api, authGeneration, hostedRuntime, runtimeSlot]);
  const client = hostedRuntime?.client ?? localClient;
  const studio = useDesktopArchiveStudio((chatId) => {
    useTabs.getState().openTab({ kind: "chat", title: "Chat", chatId, chatView: "conversation", closable: false });
    const id = useTabs.getState().activeTabId;
    if (id) activateStudioTab(id);
  });
  if (!client) return null;
  return <ArchivedChatsPage key={`${userId}:${runtimeSlot}:${authGeneration}`} client={client} projects={projects}
    onChanged={() => { if (archive) archive.changed("page"); else setLocalVersion((version) => version + 1); }}
    refreshVersion={archive ? archive.version : localVersion} {...(studio ? { studio } : {})} {...(kindFilter ? { kindFilter } : {})} />;
}
