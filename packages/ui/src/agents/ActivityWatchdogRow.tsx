import { CircleAlert, Clock, TriangleAlert } from "lucide-react";
import { useState } from "react";
import type { InboxActionType } from "@matrix-os/contracts/agents-orchestration";
import { AgentsInfoTip } from "./AgentsInfoTip.js";
import { Button } from "../Button.js";
import { border, muted } from "./agent-styles.js";
import { agoText, formatActivityTime, formatAge, type InboxRowModel } from "./inbox-model.js";
import { DOT, PILL_STYLE } from "./inbox-presentation.js";

export function PreventedWaitRow({ row, selected, onSelect }: { row: InboxRowModel; selected: boolean; onSelect(): void }) {
  return <div data-prevented-row className="relative flex flex-col gap-2 rounded-[10px] border p-4 text-xs" style={border}>
    <div className="flex items-center gap-2">
      <CircleAlert aria-hidden size={14} style={{ color: DOT.stalled }} />
      <button type="button" onClick={onSelect} aria-current={selected ? "true" : undefined}
        data-testid="agents-inbox-row" data-item-id={row.item.id}
        className="min-w-0 flex-1 text-left font-normal after:absolute after:inset-0 after:rounded-[10px] focus-visible:after:ring-2">
        {row.item.title}
      </button>
      <span className="rounded px-1.5 py-0.5" style={PILL_STYLE.info}>Prevented</span>
    </div>
    <div className="flex items-center gap-1" style={muted}>{row.item.preview}
      <span className="relative"><AgentsInfoTip text="The wait was rejected before it could create a cycle." /></span>
    </div>
  </div>;
}

export function ActivityWatchdogRow({ row, selected, now, progressAt, onSelect, onAction, onShowCycle, cycleActionsRef }: {
  row: InboxRowModel; selected: boolean; now: number; progressAt?: string;
  onSelect(): void; onAction(type: InboxActionType): Promise<void>; onShowCycle(): void;
  cycleActionsRef?: (target: HTMLDivElement | null) => void;
}) {
  const { item } = row;
  const deadlock = item.kind === "deadlock";
  const tone = deadlock ? "failed" : "stalled";
  const last = progressAt ? new Date(progressAt) : null;
  const minutes = last ? Math.max(0, Math.floor((now - last.getTime()) / 60_000)) : null;
  const repingMinutes = item.kind === "stalled" && item.state === "open" && !item.readAt
    && item.nextRepingAt && row.lastSeenAt === undefined
    ? Math.ceil((Date.parse(item.nextRepingAt) - now) / 60_000) : 0;
  const title = minutes === null ? item.preview || item.title : `No progress for ${minutes} min`;
  const age = formatAge(item.createdAt, now);
  const detected = agoText(age);
  const label = deadlock ? "Deadlock" : "Stalled";
  const Icon = deadlock ? TriangleAlert : Clock;
  const [busy, setBusy] = useState(false);
  async function act(type: InboxActionType) {
    setBusy(true);
    try { await onAction(type); } finally { setBusy(false); }
  }
  return <div className="flex flex-col gap-2 border p-4" style={{
    ...border, borderColor: selected ? DOT[tone] : border.borderColor, borderRadius: selected ? 0 : 10,
    background: "var(--studio-surface-base, var(--card))",
  }}>
    <button type="button" onClick={onSelect} aria-current={selected ? "true" : undefined}
      data-testid="agents-inbox-row" data-item-id={item.id} className="flex flex-col gap-2 text-left outline-none focus-visible:ring-2">
      <span className="flex w-full items-center gap-2 text-xs" style={muted}>
        <Icon size={16} aria-hidden /><span className="min-w-0 flex-1 truncate">{deadlock
          ? `${row.computerName} · Wait graph` : [item.title, item.harness, row.computerName].filter(Boolean).join(" · ")}</span>
        <span className="rounded px-1.5 py-0.5 font-medium" style={PILL_STYLE[tone]}>{label}</span>
      </span>
      <strong className="text-[13px] font-normal leading-[18px]">{deadlock ? item.title : title}</strong>
      <span className="text-xs" style={muted}>{last ? `Idle since ${formatActivityTime(last)}`
        : deadlock ? [item.preview, `Cycle detected ${detected}`].filter(Boolean).join(" · ")
        : formatAge(item.updatedAt, now)}{repingMinutes > 0 && ` · re-ping in ${repingMinutes}m.`}</span>
    </button>
    <div className="flex flex-wrap items-center gap-2">
      {deadlock ? <>{selected && <div className="contents" ref={cycleActionsRef} />}
        <Button tone="studio" size="sm" variant="ghost" onClick={onShowCycle}>Show cycle</Button></>
        : item.actions.filter(a => a.type === "nudge" || a.type === "interrupt" || a.type === "open").map(a =>
          <Button tone="studio" key={a.type} size="sm" variant={a.type === "nudge" ? "primary" : a.type === "open" ? "ghost" : "secondary"}
            disabled={busy} onClick={() => void act(a.type)}>{a.label}</Button>)}
    </div>
  </div>;
}
