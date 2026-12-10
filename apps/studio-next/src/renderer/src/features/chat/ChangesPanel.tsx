import { canonicalChatToolActivities } from "@matrix-os/contracts";
import { DiffCard, EmptyState, Icon, StatusGlyph } from "@matrix-os/studio-ui";
import { FileDiff, FilePen } from "lucide-react";
import { useMemo } from "react";
import { useWorkspace } from "@/platform/workspace";
import { useChatStore } from "./store";
import { latestRuns, parseUnifiedDiff, type ChatDetail, type DiffItem } from "./transcript";

/**
 * Changes (the chat header's file icon): every file the active chat's agent edited, newest
 * first, with the diff when the harness sent one. Read-only; it never touches the files.
 */
export interface ChangedFile { id: string; path: string; state: "done" | "working" | "failed"; diff: DiffItem | null }

export function changedFiles(detail: Pick<ChatDetail, "runs" | "activities">): ChangedFile[] {
  const files: ChangedFile[] = [];
  const runs = [...latestRuns(detail).values()].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  for (const run of runs) {
    for (const activity of canonicalChatToolActivities(run, detail.activities)) {
      if (activity.kind !== "file_change") continue;
      const fallback = activity.previewKind === "path" ? activity.preview : undefined;
      const diff = parseUnifiedDiff(`${activity.id}:diff`, activity.detail, fallback);
      const path = diff?.path ?? fallback ?? activity.preview ?? activity.label;
      files.push({ id: activity.id, path, state: activity.state === "running" ? "working" : activity.state === "failed" ? "failed" : "done", diff });
      if (files.length >= 50) return files;
    }
  }
  return files;
}

function useActiveChatChanges(): { chatId: string | undefined; files: ChangedFile[] } {
  const chatId = useWorkspace((state) => {
    const tab = state.tabs.find((candidate) => candidate.id === state.activeTabId);
    return tab?.kind === "chat" && typeof tab.params.chatId === "string" ? tab.params.chatId : undefined;
  });
  const detail = useChatStore((state) => (chatId ? state.details[chatId]?.detail : undefined));
  const files = useMemo(() => (detail ? changedFiles(detail) : []), [detail]);
  return { chatId, files };
}

/** The right panel strip's count on Changes (3b.14): files the active chat changed. */
export function useChatChangesCount(): number | null {
  return useActiveChatChanges().files.length || null;
}

export function ChatChangesPanel() {
  const { chatId, files } = useActiveChatChanges();
  if (!chatId || files.length === 0) {
    return (
      <div className="p-2">
        <EmptyState icon={FileDiff} title={chatId ? "No changes yet" : "Open a chat"} description={chatId ? "Files this chat edits show here." : "Changes belong to a chat."} className="w-full" />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2 p-2">
      {files.map((file) => (file.diff ? (
        <DiffCard key={file.id} path={file.path} adds={file.diff.adds} dels={file.diff.dels} lines={file.diff.lines} />
      ) : (
        <div key={file.id} className="flex h-7 items-center gap-2 px-2">
          <StatusGlyph status={file.state} />
          <Icon icon={FilePen} size={14} className="shrink-0 text-text-muted" />
          <span className="type-mono min-w-0 flex-1 truncate text-text-primary">{file.path}</span>
        </div>
      )))}
    </div>
  );
}
