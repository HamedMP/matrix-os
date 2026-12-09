import type { CanonicalChatRecord } from "@matrix-os/contracts";
import { EmptyState, PageTabs, SearchField, SessionRow as SessionRowView, type AgentStatus } from "@matrix-os/studio-ui";
import { Archive, MessageSquare, Pin } from "lucide-react";
import { useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useClient } from "@/platform/client";
import type { SessionRow, ShellContext } from "@/platform/feature";
import { fixtureActive } from "@/platform/launch";
import { useComputers } from "@/platform/use-computers";
import { useWorkspace } from "@/platform/workspace";
import { deleteChatDialog, openChatMenu, renameChatDialog, type ChatMenuTarget } from "./menu";
import { projectLetter, useChatProjects, useProjectsStore } from "./projects";
import { chatApi, loadArchived, loadList, loadMasters, useChatEvents, useChatStore } from "./store";

/**
 * History and resume: every chat on every computer, newest first. Rows feed the Studio tree
 * (computer › project › Chats, or the computer-less Chats group) and the right panel, which
 * searches and has Archived. Opening a row resumes the chat in a tab (or focuses its tab).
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

export function rowMeta(record: CanonicalChatRecord, now = Date.now()): { meta: string; tone?: SessionRow["metaTone"] } {
  const status = recordStatus(record);
  if (status === "needs-you") return { meta: "Needs you", tone: "needs-you" };
  if (status === "failed") return { meta: "Failed", tone: "failed" };
  if (status === "done") return { meta: "Done" };
  return { meta: ago(record.chat.activityAt ?? record.chat.updatedAt, now), ...(status === "working" ? { tone: "working" as const } : {}) };
}

export function openChat(ctx: Pick<ShellContext, "openTab">, slot: string, record: Pick<CanonicalChatRecord, "chat">) {
  const existing = useWorkspace.getState().tabs.find((tab) => tab.kind === "chat" && tab.params.chatId === record.chat.id);
  if (existing) {
    useWorkspace.getState().activateTab(existing.id);
    return;
  }
  ctx.openTab({ kind: "chat", title: record.chat.title, computer: slot, params: { chatId: record.chat.id } });
}

const byActivity = (a: CanonicalChatRecord, b: CanonicalChatRecord) =>
  Number(b.chat.userState?.pinned === true) - Number(a.chat.userState?.pinned === true)
  || Date.parse(b.chat.activityAt ?? b.chat.updatedAt) - Date.parse(a.chat.activityAt ?? a.chat.updatedAt);

/** Loads each computer's chat list once and keeps its event stream open. */
function ChatSlotSync({ slot }: { slot: string }) {
  const client = useClient();
  const loaded = useChatStore((state) => state.listLoaded[slot] === true);
  useChatEvents(slot);
  useChatProjects(slot);
  useEffect(() => {
    if (!loaded) {
      void loadList(client, slot);
      void loadMasters(client, slot);
    }
  }, [client, loaded, slot]);
  return null;
}

/** Overlay: keeps every online computer's chats in sync (the tree and history read from the store). */
export function ChatSync() {
  const { computers } = useComputers();
  const slots = computers.length ? computers.filter((computer) => computer.health !== "offline").map((computer) => computer.slot) : ["primary"];
  return <>{slots.map((slot) => <ChatSlotSync key={slot} slot={slot} />)}</>;
}

/** Active, non-master chats of every computer, pinned first then newest. */
function useActiveRecords(): { slot: string; record: CanonicalChatRecord }[] {
  const records = useChatStore((state) => state.records);
  const masters = useChatStore((state) => state.masters);
  return useMemo(() => {
    const masterIds = new Set(Object.values(masters).flat());
    return Object.values(records)
      .filter((entry) => entry.record.chat.lifecycle === "active" && !masterIds.has(entry.record.chat.id))
      .sort((a, b) => byActivity(a.record, b.record));
  }, [records, masters]);
}

/** Session source for the Studio tree. Fixture mode shows the Figma rows instead (studio feature). */
export function useChatSessionRows(): readonly SessionRow[] {
  const figma = fixtureActive("figma");
  const records = useActiveRecords();
  const projectsBySlot = useProjectsStore((state) => state.bySlot);
  const activeChatId = useWorkspace((state) => {
    const tab = state.tabs.find((candidate) => candidate.id === state.activeTabId);
    return tab?.kind === "chat" ? tab.params.chatId : undefined;
  });
  return useMemo(() => {
    if (figma) return [];
    const now = Date.now();
    return records.slice(0, MAX_ROWS).map(({ slot, record }): SessionRow => {
      const project = record.projectId ? projectsBySlot[slot]?.projects.find((candidate) => candidate.id === record.projectId) : undefined;
      const { meta, tone } = rowMeta(record, now);
      return {
        id: `chat:${record.chat.id}`,
        // A chat in a project sits under computer › project; a plain chat in the Chats group.
        computer: project ? slot : null,
        ...(project ? { project: { id: `${slot}:${project.id}`, name: project.name, letter: projectLetter(project.name) } } : {}),
        icon: record.chat.userState?.pinned ? Pin : MessageSquare,
        title: record.chat.title,
        status: recordStatus(record),
        meta,
        ...(tone ? { metaTone: tone } : {}),
        selected: activeChatId === record.chat.id,
        open: (ctx) => openChat(ctx, slot, record),
      };
    });
  }, [figma, records, projectsBySlot, activeChatId]);
}

function computerLabel(computers: ReturnType<typeof useComputers>["computers"], slot: string) {
  return computers.find((computer) => computer.slot === slot)?.label ?? (slot === "primary" ? "Main computer" : slot);
}

/** Right panel: search, resume and manage chats; Archived restores or deletes. */
export function ChatHistoryPanel() {
  const client = useClient();
  const { computers } = useComputers();
  const active = useActiveRecords();
  const archivedBySlot = useChatStore((state) => state.archived);
  const [view, setView] = useState<"active" | "archived">("active");
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ slot: string; record: CanonicalChatRecord }[] | null>(null);
  const slots = useMemo(() => (computers.length ? computers.filter((computer) => computer.health !== "offline").map((computer) => computer.slot) : ["primary"]), [computers]);

  useEffect(() => {
    if (view !== "archived") return;
    for (const slot of slots) void loadArchived(client, slot);
  }, [client, slots, view]);

  const archived = useMemo(() => slots.flatMap((slot) => (archivedBySlot[slot] ?? []).map((record) => ({ slot, record })))
    .sort((a, b) => Date.parse(b.record.chat.archivedAt ?? b.record.chat.updatedAt) - Date.parse(a.record.chat.archivedAt ?? a.record.chat.updatedAt)), [archivedBySlot, slots]);
  const base = view === "active" ? active : archived;

  useEffect(() => {
    const text = query.trim();
    if (!text) { setFound(null); return; }
    const local = () => base.filter((entry) => entry.record.chat.title.toLowerCase().includes(text.toLowerCase()));
    if (view === "archived") { setFound(local()); return; }
    let live = true;
    const timer = setTimeout(() => {
      Promise.all(slots.map((slot) => chatApi(client, slot).search(text).then((page) => page.items.map((record) => ({ slot, record })))))
        .then((pages) => { if (live) setFound(pages.flat().sort((a, b) => byActivity(a.record, b.record))); }, (error: unknown) => {
          console.warn("[chat] search failed", error instanceof Error ? error.name : "UnknownError");
          if (live) setFound(local());
        });
    }, 200);
    return () => { live = false; clearTimeout(timer); };
  }, [base, client, query, slots, view]);

  const rows = found ?? base;
  const many = slots.length > 1;
  const open = (entry: ChatMenuTarget) => openChat({ openTab: (tab) => useWorkspace.getState().openTab(tab) }, entry.slot, entry.record);
  const onContextMenu = (entry: ChatMenuTarget) => (event: MouseEvent) => {
    event.preventDefault();
    openChatMenu(entry, { x: event.clientX, y: event.clientY });
  };
  const onKeyDown = (entry: ChatMenuTarget) => (event: KeyboardEvent) => {
    if (event.key === "F2") { event.preventDefault(); renameChatDialog(entry); }
    else if (event.key === "Delete" || (event.key === "Backspace" && (event.metaKey || event.ctrlKey))) {
      event.preventDefault();
      deleteChatDialog(entry);
    } else if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
      openChatMenu(entry, { x: rect.left + 24, y: rect.bottom });
    }
  };

  return (
    <div className="flex flex-col gap-2 p-2">
      <SearchField shortcut="" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search chats" aria-label="Search chats" />
      <PageTabs<"active" | "archived">
        label="Chats"
        value={view}
        onChange={setView}
        tabs={[{ value: "active", label: "Chats", count: active.length }, { value: "archived", label: "Archived", ...(slots.some((slot) => archivedBySlot[slot]) ? { count: archived.length } : {}) }]}
      />
      {rows.length === 0 ? (
        <EmptyState
          icon={view === "archived" ? Archive : MessageSquare}
          title={query ? "No chats match" : view === "archived" ? "Nothing archived" : "No chats yet"}
          description={query ? "Try other words." : view === "archived" ? "Archived chats wait here." : "Press ⌘N to start one."}
          className="w-full"
        />
      ) : (
        <div className="flex flex-col">
          {rows.slice(0, MAX_ROWS).map((entry) => {
            const { meta } = rowMeta(entry.record);
            return (
              <SessionRowView
                key={entry.record.chat.id}
                indent={8}
                icon={entry.record.chat.userState?.pinned ? Pin : MessageSquare}
                title={entry.record.chat.title}
                status={recordStatus(entry.record)}
                meta={many ? `${computerLabel(computers, entry.slot)} · ${meta}` : meta}
                onClick={() => open(entry)}
                onContextMenu={onContextMenu(entry)}
                onKeyDown={onKeyDown(entry)}
                aria-label={`${entry.record.chat.title}. Right-click for actions`}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}
