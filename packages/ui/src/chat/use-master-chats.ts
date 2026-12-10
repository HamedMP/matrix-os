import { useEffect, useState } from "react";
import { masterChatHeadline, type ChatMasterScope } from "@matrix-os/contracts";
import type { Ws5ChatClient } from "./ws5-chat-client.js";

/** One master chat as Studio's pinned slot shows it (Figma 5.1 `3060:17209`). */
export interface MasterChatRow {
  chatId: string;
  scope: ChatMasterScope;
  /** Tab and row title: "Matrix · global", "Matrix · <computer>", "Matrix · <project>". */
  title: string;
  /** The subheader line, e.g. "Master chat · sees every computer and project". */
  scopeLabel: string;
}

export function masterChatRow(input: { scope: ChatMasterScope; chatId: string }, refLabel?: string): MasterChatRow {
  const colon = input.scope.indexOf(":");
  const ref = colon < 0 ? undefined : input.scope.slice(colon + 1);
  const name = input.scope === "global" ? "global" : refLabel ?? ref ?? input.scope;
  return { chatId: input.chatId, scope: input.scope, title: `Matrix · ${name}`, scopeLabel: masterChatHeadline(input.scope, refLabel) };
}

const scopeOrder = (scope: ChatMasterScope) => (scope === "global" ? 0 : scope.startsWith("computer:") ? 1 : 2);

/**
 * The owner's master chats on this computer's gateway, global first: ensures the global master (idempotent) and lists
 * the others. Empty while loading, when off, or on any failure (logged by error name only). A new `revision` re-lists,
 * for a host that just ensured another scope's master (the 5.1 scope switch).
 */
export function useMasterChats(client: Pick<Ws5ChatClient, "ensureMaster" | "listMasters"> | null, enabled: boolean, revision = 0): MasterChatRow[] {
  const [rows, setRows] = useState<MasterChatRow[]>([]);
  useEffect(() => {
    if (!enabled || !client) return;
    let live = true;
    void (async () => {
      try {
        await client.ensureMaster("global");
        const masters = await client.listMasters();
        if (!live) return;
        setRows(masters.map((master) => masterChatRow({ scope: master.scope, chatId: master.record.chat.id }))
          .sort((left, right) => scopeOrder(left.scope) - scopeOrder(right.scope)));
      } catch (error: unknown) {
        console.warn("[chat] Master chats unavailable:", error instanceof Error ? error.name : "UnknownError");
        if (live) setRows([]);
      }
    })();
    return () => { live = false; };
  }, [client, enabled, revision]);
  return enabled && client ? rows : [];
}
