import { ChevronDown, ChevronRight, X } from "lucide-react";
import { useState, type ReactNode } from "react";

import { cn } from "../lib/utils";
import { AgentIcon } from "./agent-icon";
import { AgentStatus } from "./agent-status";
import { Kbd } from "./kbd";
import type { Status } from "./status";

export type SessionTreeData = {
  readonly id: string;
  readonly parentId?: string | null | undefined;
  readonly childKind?: "subagent" | "shell" | "process" | null | undefined;
  readonly name?: string | null | undefined;
  readonly title: string;
  readonly agent?: string | null | undefined;
  readonly icon?: ReactNode;
  readonly computer?: string | undefined;
  readonly status?: Status | undefined;
  readonly startedAt?: string | null | undefined;
  readonly selected?: boolean | undefined;
  readonly numberHint?: string | undefined;
  readonly closeHint?: string | undefined;
  readonly onSelect: () => void;
  readonly onClose?: (() => void) | undefined;
};

export type SessionTreeNode = { readonly session: SessionTreeData; readonly children: readonly SessionTreeNode[] };

export const arrangeSessionTree = (sessions: readonly SessionTreeData[]): readonly SessionTreeNode[] => {
  const nodes = new Map(sessions.map((session) => [session.id, { session, children: [] as SessionTreeNode[] }]));
  const roots: SessionTreeNode[] = [];
  for (const [id, node] of nodes) {
    const parentId = node.session.parentId;
    const parent = parentId ? nodes.get(parentId) : undefined;
    const trail = new Set([id]);
    let ancestor = parent;
    while (ancestor && !trail.has(ancestor.session.id)) {
      trail.add(ancestor.session.id);
      const next = ancestor.session.parentId;
      ancestor = next ? nodes.get(next) : undefined;
    }
    if (parent && !ancestor) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
};

const sessionAge = (startedAt: string, now: number) => {
  const minutes = Math.max(0, Math.floor((now - Date.parse(startedAt)) / 60_000));
  if (!Number.isFinite(minutes)) return undefined;
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 1440)}d`;
};

export const SessionTreeRow = ({
  node,
  nested = false,
  showComputer = false,
  now,
}: {
  readonly node: SessionTreeNode;
  readonly nested?: boolean;
  readonly showComputer?: boolean;
  readonly now?: number | undefined;
}) => {
  const [expanded, setExpanded] = useState(true);
  const { session, children } = node;
  const hasChildren = children.length > 0;
  const name = session.name || session.title;
  const title = session.name && session.name !== session.title ? session.title : undefined;
  const age = !nested && session.startedAt && now !== undefined ? sessionAge(session.startedAt, now) : undefined;
  const showStatus = session.status && !(session.childKind === "shell" && session.status === "idle");
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <li className="min-w-0 list-none">
      <div
        data-slot="session-tree-row"
        className={cn(
          "group/tree relative flex h-row min-w-0 items-center gap-1.5 rounded-sm px-2 text-body text-foreground hover:bg-sidebar-hover",
          session.selected && "bg-sidebar-selected hover:bg-sidebar-selected",
        )}
      >
        {nested ? (
          <span aria-hidden="true" className="-mt-3 h-4 w-2.5 shrink-0 rounded-bl-sm border-b border-l border-input" />
        ) : null}
        <button
          type="button"
          aria-current={session.selected ? "page" : undefined}
          aria-label={title ? `${name} · ${title}` : name}
          aria-expanded={hasChildren ? expanded : undefined}
          title={title ? `${name} · ${title}` : name}
          className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={session.onSelect}
          onKeyDown={(event) => {
            if (!hasChildren || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            setExpanded(event.key === "ArrowRight");
          }}
        >
          {session.icon ?? (
            <AgentIcon
              agent={session.childKind === "shell" ? undefined : session.agent}
              kind={session.childKind === "process" || session.childKind === "shell" ? session.childKind : undefined}
            />
          )}
          {title ? (
            <span className="flex min-w-0 items-center gap-1">
              <span className="max-w-24 shrink-0 truncate">{name}</span>
              <span className="min-w-0 truncate text-muted-foreground">· {title}</span>
            </span>
          ) : (
            <span className="min-w-0 truncate">{name}</span>
          )}
        </button>
        {showComputer && session.computer ? (
          <span className="max-w-20 shrink-0 truncate text-caption text-muted-foreground" title={session.computer}>
            {session.computer}
          </span>
        ) : null}
        {hasChildren ? (
          <button
            type="button"
            tabIndex={-1}
            aria-label={`${expanded ? "Collapse" : "Expand"} ${name}`}
            aria-expanded={expanded}
            title={expanded ? "Collapse · ←" : "Expand · →"}
            className="flex shrink-0 items-center gap-0.5 rounded-sm text-caption text-muted-foreground hover:text-foreground"
            onClick={() => setExpanded(!expanded)}
          >
            <Chevron aria-hidden="true" className="size-3" />
            {expanded ? null : children.length}
          </button>
        ) : null}
        {age ? <span className="shrink-0 text-caption text-muted-foreground tabular-nums">{age}</span> : null}
        {showStatus && session.status ? <AgentStatus status={session.status} /> : null}
        {session.numberHint ? (
          <Kbd tone="hint" className="absolute right-2 hidden hints-session:inline-flex">
            {session.numberHint}
          </Kbd>
        ) : null}
        {session.onClose ? (
          <button
            type="button"
            aria-label={`Close ${name}`}
            title={session.closeHint ? `Close ${name} · ${session.closeHint}` : `Close ${name}`}
            className="absolute right-1 grid size-6 place-items-center rounded-sm bg-sidebar-hover text-muted-foreground opacity-0 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover/tree:opacity-100"
            onClick={session.onClose}
          >
            <X className="size-3.5" />
          </button>
        ) : null}
      </div>
      {hasChildren ? (
        <ul aria-label={`${name} children`} hidden={!expanded} className="ml-4">
          {children.map((child) => (
            <SessionTreeRow key={child.session.id} node={child} nested now={now} />
          ))}
        </ul>
      ) : null}
    </li>
  );
};
