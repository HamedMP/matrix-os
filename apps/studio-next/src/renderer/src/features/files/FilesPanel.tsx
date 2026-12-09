import type { FileEntry } from "@matrix-os/contracts/files-api";
import { ChevronDown, ChevronRight, File, Folder, ListFilter, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { Icon, IconButton, SearchField, Spinner } from "@matrix-os/studio-ui";
import { useWorkspace } from "@/platform/workspace";
import { filesApi } from "./api";
import { joinPath, sortEntries } from "./model";
import { openFilesTab } from "./open";

const GIT_LETTER: Record<string, { letter: string; tone: string }> = {
  modified: { letter: "M", tone: "text-status-info" },
  added: { letter: "A", tone: "text-status-done" },
  untracked: { letter: "U", tone: "text-status-done" },
  deleted: { letter: "D", tone: "text-status-failed" },
  renamed: { letter: "R", tone: "text-status-info" },
};
const MAX_CHILDREN = 300;

/**
 * Files right panel (Figma 3b.6 `3037:2100`): the computer's tree beside a terminal or chat,
 * with git letters, a filter and refresh. Folders expand in place; a file opens in a Files tab.
 */
export function FilesPanel() {
  const active = useWorkspace((state) => state.tabs.find((tab) => tab.id === state.activeTabId) ?? null);
  const slot = active?.computer ?? "primary";
  const [filter, setFilter] = useState("");
  const [showFilter, setShowFilter] = useState(false);
  const [reload, setReload] = useState(0);
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-8 shrink-0 items-center gap-1 pr-1.5 pl-3">
        <span className="type-small min-w-0 flex-1 truncate text-text-muted">~/</span>
        <IconButton icon={ListFilter} label="Filter files" active={showFilter} onClick={() => setShowFilter((value) => !value)} />
        <IconButton icon={RefreshCw} label="Refresh" onClick={() => setReload((value) => value + 1)} />
      </div>
      {showFilter ? (
        <div className="shrink-0 px-2 pb-2">
          <SearchField autoFocus shortcut="" placeholder="Search files" value={filter} onChange={(event) => setFilter(event.target.value)} aria-label="Filter files" />
        </div>
      ) : null}
      <div role="tree" aria-label="Files" className="min-h-0 flex-1 overflow-y-auto px-1 pb-2">
        <Branch path="" depth={0} filter={filter.trim().toLowerCase()} reload={reload} slot={slot} />
      </div>
    </div>
  );
}

function Branch({ path, depth, filter, reload, slot }: { path: string; depth: number; filter: string; reload: number; slot: string }) {
  const [entries, setEntries] = useState<FileEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    filesApi.list(path, controller.signal).then(
      (result) => { if (controller.signal.aborted) return; setEntries(sortEntries(result.entries).slice(0, MAX_CHILDREN)); setFailed(false); },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("[files] panel list failed", error instanceof Error ? error.name : "UnknownError");
        setFailed(true);
      },
    );
    return () => controller.abort();
  }, [path, reload]);
  if (failed) return <div className="type-small px-2 py-1 text-text-muted" style={{ paddingLeft: 8 + depth * 14 }}>Can’t read this folder.</div>;
  if (!entries) return <div className="px-2 py-1" style={{ paddingLeft: 8 + depth * 14 }}><Spinner size={12} /></div>;
  const shown = filter ? entries.filter((entry) => entry.type === "directory" || entry.name.toLowerCase().includes(filter)) : entries;
  return (
    <div role="group">
      {shown.map((entry) => <Node key={entry.name} entry={entry} path={joinPath(path, entry.name)} depth={depth} filter={filter} reload={reload} slot={slot} />)}
    </div>
  );
}

function Node({ entry, path, depth, filter, reload, slot }: { entry: FileEntry; path: string; depth: number; filter: string; reload: number; slot: string }) {
  const [open, setOpen] = useState(false);
  const folder = entry.type === "directory";
  const git = entry.gitStatus ? GIT_LETTER[entry.gitStatus] : undefined;
  const activate = () => {
    if (folder) setOpen((value) => !value);
    else openFilesTab(slot, `folder:${path.slice(0, Math.max(0, path.lastIndexOf("/")))}`);
  };
  return (
    <>
      <div
        role="treeitem"
        aria-expanded={folder ? open : undefined}
        tabIndex={0}
        onClick={activate}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") { event.preventDefault(); activate(); }
          if (event.key === "ArrowRight" && folder && !open) { event.preventDefault(); setOpen(true); }
          if (event.key === "ArrowLeft" && folder && open) { event.preventDefault(); setOpen(false); }
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const items = [...(event.currentTarget.closest("[role=tree]")?.querySelectorAll<HTMLElement>("[role=treeitem]") ?? [])];
            items[items.indexOf(event.currentTarget) + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
          }
        }}
        className="flex h-[26px] cursor-default items-center gap-1.5 rounded-md pr-2 outline-none hover:bg-sidebar-hover focus-visible:ring-1 focus-visible:ring-ring"
        style={{ paddingLeft: 6 + depth * 14 }}
      >
        {folder ? <Icon icon={open ? ChevronDown : ChevronRight} size={12} className="text-text-faint" /> : <span className="w-3" />}
        <Icon icon={folder ? Folder : File} size={14} className="text-text-muted" />
        <span className="type-small min-w-0 flex-1 truncate text-text-primary">{entry.name}</span>
        {git ? <span className={`type-caption-medium ${git.tone}`}>{git.letter}</span> : null}
      </div>
      {folder && open ? <Branch path={path} depth={depth + 1} filter={filter} reload={reload} slot={slot} /> : null}
    </>
  );
}
