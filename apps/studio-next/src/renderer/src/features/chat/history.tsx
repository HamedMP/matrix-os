import type { CanonicalChatRecord } from "@matrix-os/contracts";
import { EmptyState, SearchField, SessionRow as SessionRowView, type AgentStatus } from "@matrix-os/studio-ui";
import { MessageSquare } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useClient } from "@/platform/client";
import type { SessionRow, ShellContext } from "@/platform/feature";
import { fixtureActive } from "@/platform/launch";
import { useWorkspace } from "@/platform/workspace";
import { chatApi, loadList, useChatEvents, useChatStore } from "./store";

/**
 * History and resume: every chat on the computer, newest first, in the Studio tree's "Chats"
 * group and in the right panel (searchable). Opening one resumes it in a tab (or focuses its tab).
 */
const MAX_ROWS = 50;

export function recordStatus(record: CanonicalChatRecord): AgentStatus {
  const run = record.activeRun?.status;
  if (run === "waiting_for_approval" || run === "waiting_for_input" || record.chat.attention === "approval_required" || record.chat.attention === "input_required") return "needs-you";
  if (run) return "working";
  if (record.chat.attention === "failed") return "failed";
  if (record.latestSuccessfulCompletion?.unacknowledged) return "done";
  return "idle";
}

export function ago(iso: string | undefined, now = Date.now()): string {
  if (!iso) return "";
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.round(hours / 24)}d`;
}

export function openChat(ctx: Pick<ShellContext, "openTab">, slot: string, record: Pick<CanonicalChatRecord, "chat">) {
  const existing = useWorkspace.getState().tabs.find((tab) => tab.kind === "chat" && tab.params.chatId === record.chat.id);
  if (existing) {
    useWorkspace.getState().activateTab(existing.id);
    return;
  }
  ctx.openTab({ kind: "chat", title: record.chat.title, computer: slot, params: { chatId: record.chat.id } });
}

function useRecords(slot: string) {
  const client = useClient();
  const records = useChatStore((state) => state.records);
  const listLoaded = useChatStore((state) => state.listLoaded);
  useChatEvents(slot);
  useEffect(() => {
    if (!listLoaded) void loadList(client, slot);
  }, [client, listLoaded, slot]);
  return useMemo(() => Object.values(records)
    .filter((entry) => entry.slot === slot && entry.record.chat.lifecycle === "active")
    .sort((a, b) => Date.parse(b.record.chat.activityAt ?? b.record.chat.updatedAt) - Date.parse(a.record.chat.activityAt ?? a.record.chat.updatedAt)),
  [records, slot]);
}

/** Session source for the Studio tree. Fixture mode shows the Figma rows instead (studio feature). */
export function useChatSessionRows(): readonly SessionRow[] {
  const figma = fixtureActive("figma");
  const records = useRecords("primary");
  const activeChatId = useWorkspace((state) => {
    const tab = state.tabs.find((candidate) => candidate.id === state.activeTabId);
    return tab?.kind === "chat" ? tab.params.chatId : undefined;
  });
  return useMemo(() => (figma ? [] : records.slice(0, MAX_ROWS).map(({ slot, record }): SessionRow => {
    const status = recordStatus(record);
    return {
      id: `chat:${record.chat.id}`,
      computer: null,
      icon: MessageSquare,
      title: record.chat.title,
      status,
      meta: status === "needs-you" ? "Needs you" : status === "done" ? "Done" : status === "failed" ? "Failed" : ago(record.chat.activityAt ?? record.chat.updatedAt),
      ...(status === "needs-you" ? { metaTone: "needs-you" as const } : status === "failed" ? { metaTone: "failed" as const } : status === "working" ? { metaTone: "working" as const } : {}),
      selected: activeChatId === record.chat.id,
      open: (ctx) => openChat(ctx, slot, record),
    };
  })), [figma, records, activeChatId]);
}

/** Right panel: search and resume any chat. */
export function ChatHistoryPanel() {
  const client = useClient();
  const records = useRecords("primary");
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<CanonicalChatRecord[] | null>(null);
  useEffect(() => {
    const text = query.trim();
    if (!text) { setFound(null); return; }
    const timer = setTimeout(() => {
      chatApi(client, "primary").search(text).then((page) => setFound(page.items), (error: unknown) => {
        console.warn("[chat] search failed", error instanceof Error ? error.name : "UnknownError");
        setFound(records.map((entry) => entry.record).filter((record) => record.chat.title.toLowerCase().includes(text.toLowerCase())));
      });
    }, 200);
    return () => clearTimeout(timer);
  }, [client, query, records]);
  const rows = found ?? records.map((entry) => entry.record);
  const open = (record: CanonicalChatRecord) => openChat({ openTab: (tab) => useWorkspace.getState().openTab(tab) }, "primary", record);
  return (
    <div className="flex flex-col gap-2 p-2">
      <SearchField shortcut="" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search chats" aria-label="Search chats" />
      {rows.length === 0 ? (
        <EmptyState icon={MessageSquare} title={query ? "No chats match" : "No chats yet"} description={query ? "Try other words." : "Press ⌘N to start one."} className="w-full" />
      ) : (
        <div className="flex flex-col">
          {rows.slice(0, MAX_ROWS).map((record) => (
            <SessionRowView key={record.chat.id} indent={8} icon={MessageSquare} title={record.chat.title}
              status={recordStatus(record)} meta={ago(record.chat.activityAt ?? record.chat.updatedAt)} onClick={() => open(record)} />
          ))}
        </div>
      )}
    </div>
  );
}
