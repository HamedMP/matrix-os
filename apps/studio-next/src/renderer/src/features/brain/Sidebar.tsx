import { CalendarDays, ChevronDown, ChevronRight, FileText, Monitor, Plus, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { BrainTreeEntry } from "@matrix-os/contracts/brain";
import { useClient } from "@/platform/client";
import { notify } from "@/platform/notifications";
import { shellContext } from "@/platform/shell-context";
import { useWorkspace } from "@/platform/workspace";
import { Icon, IconButton, Overline, SearchField, SidebarItem } from "@matrix-os/studio-ui";
import { focusOnRailEnter, KIND, noteTabId, openAsk, openNote, openSearch } from "./actions";
import { brainApi } from "./api";
import { localDate, noteTitle } from "./markdown";
import { useNewNote } from "./NewNoteDialog";
import { useBrain } from "./store";

/** Today's local date ("2026-12-10"), turning over at local midnight while the app stays open. */
function useToday(): string {
  const [today, setToday] = useState(localDate);
  useEffect(() => {
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
    const timer = setTimeout(() => setToday(localDate()), Math.min(midnight.getTime() - now.getTime(), 24 * 3_600_000));
    return () => clearTimeout(timer);
  }, [today]);
  return today;
}

/** Brain sidebar (A1 `3158:149730`): search, Today, Ask, the vault tree (folders open in place), and the computer it lives on. */
export function BrainSidebar() {
  const client = useClient();
  const dirs = useBrain((state) => state.dirs);
  const expanded = useBrain((state) => state.expanded);
  const status = useBrain((state) => state.status);
  const rootState = useBrain((state) => state.rootState);
  const activeId = useWorkspace((state) => state.activeTabId);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const ctx = () => shellContext(client);

  useEffect(() => { void useBrain.getState().refresh(); }, []);
  useEffect(() => { focusOnRailEnter(shellContext(client)); }, [client]);

  const today = useToday();
  const openToday = async () => {
    try {
      // The day the person clicks, even if the sidebar has been open since before midnight.
      const note = await brainApi.daily(localDate());
      openNote(ctx(), note.path);
      void useBrain.getState().loadDir("Daily");
    } catch (error: unknown) {
      console.warn("[brain] today failed", error instanceof Error ? error.message : "unknown");
      notify({ id: "brain-today", tone: "error", title: "Today’s note didn’t open", body: "Try again in a moment." });
    }
  };

  const entryRow = (entry: BrainTreeEntry, depth: 1 | 2) => {
    if (entry.kind === "folder") {
      const open = expanded.includes(entry.path);
      return (
        <div key={entry.path} className="flex flex-col gap-px">
          <SidebarItem
            lead={<Icon icon={open ? ChevronDown : ChevronRight} size={16} className="text-text-muted" />}
            label={entry.name}
            meta={entry.noteCount ? String(entry.noteCount) : undefined}
            level={depth}
            aria-expanded={open}
            onClick={() => useBrain.getState().toggle(entry.path)}
          />
          {open ? (dirs[entry.path] ?? []).map((child) => entryRow(child, 2)) : null}
        </div>
      );
    }
    return (
      <SidebarItem
        key={entry.path}
        icon={FileText}
        label={noteTitle(entry.path)}
        level={depth}
        selected={activeId === noteTabId(entry.path)}
        onClick={() => openNote(ctx(), entry.path)}
      />
    );
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-2 pt-0.5 pb-2">
        <SearchField
          ref={search}
          placeholder="Search your brain"
          aria-label="Search your brain"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && query.trim()) openSearch(ctx(), query.trim());
            if (event.key === "Escape") { setQuery(""); search.current?.blur(); }
          }}
          className="shrink-0"
        />
        <SidebarItem icon={CalendarDays} label="Today" meta={new Date(`${today}T12:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" })} selected={activeId === noteTabId(`Daily/${today}.md`)} onClick={() => void openToday()} />
        <SidebarItem icon={Sparkles} label="Ask" selected={activeId === KIND.ask} onClick={() => openAsk(ctx())} />

        <div className="flex items-center pr-1">
          <Overline className="min-w-0 flex-1 px-2 pt-2.5 pb-1">Vault · ~/brain</Overline>
          <IconButton icon={Plus} label="New note" size="sm" onClick={() => useNewNote.getState().show("Inbox")} />
        </div>
        {(dirs[""] ?? []).map((entry) => entryRow(entry, 1))}
        {rootState === "error" && !dirs[""] ? <span className="type-small px-2 py-1.5 text-text-faint">The vault didn’t load. It retries when you come back.</span> : null}
        {rootState === "ready" && dirs[""]?.length === 0 ? <span className="type-small px-2 py-1.5 text-text-faint">No notes yet. Make one with +.</span> : null}
      </div>
      {status ? (
        <div className="type-caption flex h-8 shrink-0 items-center gap-1.5 px-4 text-text-muted">
          <Icon icon={Monitor} size={12} />
          <span className="truncate">{status.computerName} · {status.noteCount} {status.noteCount === 1 ? "note" : "notes"} · {status.state === "ready" ? "synced" : "unavailable"}</span>
        </div>
      ) : null}
    </div>
  );
}
