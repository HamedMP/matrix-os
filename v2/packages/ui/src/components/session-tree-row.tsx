import { ChevronDown, ChevronRight, Pin, X } from "lucide-react";
import { useState, type ReactNode } from "react";

import { cn } from "../lib/utils";
import { AgentIcon } from "./agent-icon";
import { AgentStatus } from "./agent-status";
import { ContextMenu, type ContextAction } from "./context-menu";
import { Kbd } from "./kbd";
import type { Status } from "./status";

export type SessionTreeData = {
  readonly id: string;
  readonly depth: number;
  readonly childKind?: "agent" | "shell" | "process" | null | undefined;
  readonly name?: string | null | undefined;
  readonly title: string;
  readonly agent?: string | null | undefined;
  readonly icon?: ReactNode;
  readonly computer?: string | undefined;
  readonly status?: Status | undefined;
  readonly startedAt?: string | null | undefined;
  readonly selected: boolean;
  readonly pinned?: boolean | undefined;
  readonly numberHint?: string | undefined;
  readonly closeHint?: string | undefined;
  readonly closeLabel: string;
  readonly onSelect: () => void;
  readonly onClose: () => void;
  readonly onRename?: ((name: string) => void) | undefined;
  readonly menu?: readonly ContextAction[] | undefined;
  readonly branch?: { count: number; expanded: boolean; toggle: () => void } | undefined;
};

const sessionAge = (startedAt: string, now: number) => {
  const minutes = Math.max(0, Math.floor((now - Date.parse(startedAt)) / 60_000));
  if (!Number.isFinite(minutes)) return undefined;
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 1440)}d`;
};

export const SessionTreeRow = ({ session, now }: { readonly session: SessionTreeData; readonly now: number }) => {
  const [renaming, setRenaming] = useState(false);
  const { branch, depth } = session;
  const name = session.name || session.title;
  const title = session.name && session.name !== session.title ? session.title : undefined;
  const age = !depth && session.startedAt ? sessionAge(session.startedAt, now) : undefined;
  const showStatus = session.status && !(session.childKind === "shell" && session.status === "idle");
  const Chevron = branch?.expanded ? ChevronDown : ChevronRight;
  const finish = (next: string) => {
    setRenaming(false);
    if (next.trim() && next.trim() !== name) session.onRename?.(next.trim());
  };
  const row = (
    <div
      data-slot="session-tree-row"
      className={cn(
        "group/tree relative flex h-row min-w-0 items-center gap-1.5 rounded-sidebar px-1.5 text-body text-foreground hover:bg-sidebar-hover",
        session.selected && "bg-sidebar-selected hover:bg-sidebar-selected",
      )}
    >
      {depth > 0 ? (
        <span aria-hidden="true" className="flex h-full shrink-0">
          {Array.from({ length: Math.min(3, depth - 1) }, (_, index) => (
            <span key={index} className="w-2.5 border-l border-input" />
          ))}
          <span className="h-4 w-2.5 rounded-bl-sm border-b border-l border-input" />
        </span>
      ) : null}
      {session.pinned ? <Pin aria-label="Pinned" className="size-3 shrink-0 text-muted-foreground" /> : null}
      {renaming ? (
        <input
          autoFocus
          aria-label={`Rename ${name}`}
          defaultValue={name}
          maxLength={120}
          className="min-w-0 flex-1 rounded-sm bg-background px-1 text-body outline-none ring-2 ring-ring"
          onFocus={(event) => event.currentTarget.select()}
          onBlur={(event) => finish(event.currentTarget.value)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Escape") setRenaming(false);
            if (event.key === "Enter") finish(event.currentTarget.value);
          }}
        />
      ) : (
        <button
          type="button"
          aria-current={session.selected ? "page" : undefined}
          aria-label={title ? `${name} · ${title}` : name}
          aria-expanded={branch?.expanded}
          title={[`${name}`, title, session.numberHint ?? "↵"].filter(Boolean).join(" · ")}
          className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={session.onSelect}
          onDoubleClick={() => {
            if (session.onRename) setRenaming(true);
          }}
          onKeyDown={(event) => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
            const key = event.shiftKey
              ? `⇧${event.key === "ArrowUp" ? "↑" : event.key === "ArrowDown" ? "↓" : ""}`
              : event.key.toUpperCase();
            const action = session.menu?.find((entry) => entry.shortcut === key);
            if (action) action.onSelect(event.currentTarget);
            else if (key === "DELETE") session.onClose();
            else if (key === "F2" && session.onRename) setRenaming(true);
            else if (branch && (key === "ARROWLEFT" || key === "ARROWRIGHT")) {
              if (branch.expanded !== (key === "ARROWRIGHT")) branch.toggle();
            } else return;
            event.preventDefault();
          }}
        >
          {session.icon ?? (
            <AgentIcon
              agent={session.childKind === "shell" ? undefined : session.agent}
              kind={session.childKind === "process" || session.childKind === "shell" ? session.childKind : undefined}
            />
          )}
          <span className="min-w-0 truncate">
            {name}
            {title ? <span className="text-muted-foreground"> · {title}</span> : null}
          </span>
        </button>
      )}
      {session.computer && !renaming ? (
        <span className="max-w-16 truncate text-caption text-muted-foreground" title={session.computer}>
          {session.computer}
        </span>
      ) : null}
      {branch ? (
        <button
          type="button"
          aria-label={`${branch.expanded ? "Collapse" : "Expand"} ${name}`}
          aria-expanded={branch.expanded}
          title={branch.expanded ? "Collapse · ←" : "Expand · →"}
          className="flex h-full min-w-5 shrink-0 items-center justify-center gap-0.5 rounded-sm text-caption text-muted-foreground hover:text-foreground"
          onClick={branch.toggle}
        >
          <Chevron aria-hidden="true" className="size-3" />
          {branch.expanded ? null : branch.count}
        </button>
      ) : null}
      {age && !renaming ? (
        <span className="shrink-0 text-caption text-muted-foreground tabular-nums">{age}</span>
      ) : null}
      {showStatus && session.status ? <AgentStatus status={session.status} /> : null}
      <span className="relative grid size-6 shrink-0 place-items-center">
        <button
          type="button"
          aria-label={session.closeLabel}
          title={`${session.closeLabel} · ${session.closeHint ?? "Delete"}`}
          className={cn(
            "grid size-6 place-items-center rounded-sm text-muted-foreground opacity-0 outline-none hover:bg-sidebar-soft hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring group-hover/tree:opacity-100 group-focus-within/tree:opacity-100",
            session.selected && "opacity-100",
            session.numberHint && "hints-session:invisible",
          )}
          onClick={session.onClose}
        >
          <X className="size-3.5" />
        </button>
        {session.numberHint ? (
          <Kbd tone="hint" className="absolute hidden hints-session:inline-flex">
            {session.numberHint.slice(-1)}
          </Kbd>
        ) : null}
      </span>
    </div>
  );
  return (
    <li className="min-w-0 list-none">
      {session.menu ? <ContextMenu actions={session.menu}>{row}</ContextMenu> : row}
      <div data-session-slot={session.id} />
    </li>
  );
};
