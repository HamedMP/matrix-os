import type { ReactNode } from "react";
import { inboxPill } from "@matrix-os/contracts/agents-orchestration";
import type { AgentsInboxStore } from "./inbox-store.js";
import { Button } from "../Button.js";
import { X } from "lucide-react";
import type { InboxRowModel } from "./inbox-model.js";
import { PILL_LABEL, PILL_STYLE, rowSubtitle } from "./inbox-presentation.js";
import { muted } from "./agent-styles.js";

/**
 * One needs-you card for every surface's notification host (34.5, 3c.2). The host
 * adapter only places it; the card and its actions are the same everywhere.
 */
export function AgentToastCard({ row, store, approval, needsYou, onOpen, onOpenInbox, onDismiss }: {
  row: InboxRowModel;
  store?: AgentsInboxStore;
  /** The bound approval card, when the item is an approval. */
  approval?: ReactNode;
  needsYou: number;
  onOpen(): void;
  onOpenInbox(): void;
  onDismiss(): void;
}) {
  const pill = inboxPill(row.item.kind);
  const cycle = row.item.source === "watchdog" && row.item.kind === "deadlock";
  function review() {
    if (!cycle) { onOpen(); return; }
    store?.activityReview?.select({ computerId: row.computerId, itemId: row.item.id });
    onOpenInbox();
    onDismiss();
  }
  return <section role="status" aria-label={`${row.item.title}: ${PILL_LABEL[pill]}`} data-testid="agent-toast"
    className="pointer-events-auto flex w-[360px] flex-col gap-2 rounded-xl border p-3 shadow-lg"
    style={{ background: "var(--studio-surface-raised, var(--bg-overlay, var(--card)))", color: "var(--studio-text-primary, var(--text-primary, var(--foreground)))", borderColor: "var(--studio-border-default, var(--border-default, var(--border)))" }}>
    <div className="flex items-center gap-2 text-xs" style={muted}>
      <span className="min-w-0 flex-1 truncate">{rowSubtitle(row.item, row.computerName)}</span>
      <span className="rounded px-1.5 py-0.5 text-[11px] font-medium" style={PILL_STYLE[pill]}>{PILL_LABEL[pill]}</span>
      <Button tone="studio" size="sm" variant="ghost" aria-label="Dismiss" onClick={onDismiss}><X size={14} aria-hidden /></Button>
    </div>
    {(!cycle && approval) || (row.item.preview ? <p className="line-clamp-2 text-xs">{row.item.preview}</p> : null)}
    <div className="flex items-center gap-2">
      <Button tone="studio" size="sm" variant="outline" onClick={review}>Review</Button>
      <Button tone="studio" size="sm" variant="ghost" className="ml-auto" onClick={onOpenInbox}>Open the inbox · {needsYou}</Button>
    </div>
  </section>;
}
