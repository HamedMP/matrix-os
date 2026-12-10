import type { ReactNode } from "react";
import { inboxPill, type InboxActionType, type InboxPill } from "@matrix-os/contracts/agents-orchestration";
import { Status } from "../studio/primitives/Status.js";
import type { StudioStatusKind } from "../studio/icon-map.js";
import "./agents-page.css";
import { formatAge, inboxLastSeen, type InboxRowModel } from "./inbox-model.js";
import { DOT, PILL_LABEL, PILL_STYLE, rowSubtitle } from "./inbox-presentation.js";
import { border, muted } from "./agent-styles.js";

/**
 * Compact row for the grouped list (Figma 3c.3 `3039:5712`): status, name · harness, age, then the last
 * line. Text from agents renders as text only. Watchdog alerts keep their Deadlock/Stalled pill.
 */
export function InboxRow({ row, now, selected, onSelect }: { row: InboxRowModel; now: number; selected: boolean; onSelect(): void }) {
  const pill = inboxPill(row.item.kind);
  const name = [row.item.title, row.item.harness].filter(Boolean).join(" · ");
  const alert = row.item.source === "watchdog" && (row.item.kind === "deadlock" || row.item.kind === "stalled");
  const tone = row.item.kind === "deadlock" ? "failed" : pill;
  const label = row.item.kind === "deadlock" ? "Deadlock" : PILL_LABEL[pill];
  return <button type="button" onClick={onSelect} aria-current={selected ? "true" : undefined}
    data-testid="agents-inbox-row" data-item-id={row.item.id} data-alert={alert ? "true" : undefined}
    data-read={row.item.readAt ? "true" : undefined} data-seen={row.lastSeenAt != null ? "true" : undefined}
    className="agents-inbox-row" style={alert && selected ? { borderColor: DOT[tone] } : undefined}>
    <span className="agents-inbox-row-top">
      <Status status={STATUS_OF[tone]} label={label} />
      <span className="agents-inbox-row-name">{name}</span>
      {alert ? <span className="agents-inbox-row-pill" style={PILL_STYLE[tone]}>{label}</span> : null}
      <span className="agents-inbox-row-age">{row.lastSeenAt != null ? inboxLastSeen(row.lastSeenAt, now) : formatAge(row.item.updatedAt, now)}</span>
    </span>
    <span className="agents-inbox-row-line">{row.item.preview ?? PILL_LABEL[pill]}</span>
  </button>;
}

const STATUS_OF: Record<InboxPill, StudioStatusKind> = { needs_you: "needs-you", stalled: "needs-you", failed: "failed", done: "done", info: "idle" };

/** Card for the full-width inbox (34.4): source line, title, preview, pill, up to 4 labelled actions. */
export function InboxCard({ row, now, onAction, approval }: { row: InboxRowModel; now: number; onAction(type: InboxActionType): void; approval?: ReactNode }) {
  const { item } = row;
  const pill = inboxPill(item.kind);
  return <article data-testid="agents-inbox-card" data-item-id={item.id} className="flex flex-col gap-1.5 border-b px-4 py-3"
    style={{ ...border, opacity: row.lastSeenAt != null ? 0.75 : undefined }}>
    <div className="flex items-center gap-2 text-xs" style={muted}>
      <span className="min-w-0 flex-1 truncate">{rowSubtitle(item, row.computerName)}</span>
      <span>{row.lastSeenAt != null ? inboxLastSeen(row.lastSeenAt, now) : formatAge(item.updatedAt, now)}</span>
      <span className="rounded px-1.5 py-0.5 text-[11px] font-medium" style={PILL_STYLE[pill]}>{PILL_LABEL[pill]}</span>
    </div>
    <h3 className="truncate text-sm font-semibold">{item.title}</h3>
    {item.preview ? <p className="line-clamp-2 text-xs" style={{ color: "var(--studio-text-muted, var(--text-secondary, var(--muted-foreground)))" }}>{item.preview}</p> : null}
    {approval ?? null}
    {(approval ? item.actions.filter((action) => action.type !== "approve" && action.type !== "deny") : item.actions).length > 0 ? <div className="mt-1 flex flex-wrap gap-1.5">
      {(approval ? item.actions.filter((action) => action.type !== "approve" && action.type !== "deny") : item.actions).map((action, index) => <button key={`${action.type}:${action.label}`} type="button" onClick={() => onAction(action.type)}
        className="rounded-md border px-2.5 py-1 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-current"
        style={index === 0
          ? { background: "var(--studio-action-primary, var(--text-primary, var(--foreground)))", color: "var(--studio-action-primary-fg, var(--bg-surface, var(--background)))", borderColor: "transparent" }
          : border}>{action.label}</button>)}
    </div> : null}
  </article>;
}
