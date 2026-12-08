import type { CSSProperties, ReactNode } from "react";
import { inboxPill } from "@matrix-os/contracts/agents-orchestration";
import type { InboxRowModel } from "./inbox-model.js";
import { PILL_LABEL, PILL_STYLE, rowSubtitle } from "./inbox-presentation.js";

const muted: CSSProperties = { color: "var(--text-tertiary, var(--muted-foreground))" };

/**
 * One needs-you card for every surface's notification host (34.5, 3c.2). The host
 * adapter only places it; the card and its actions are the same everywhere.
 */
export function AgentToastCard({ row, approval, needsYou, onOpen, onOpenInbox, onDismiss }: {
  row: InboxRowModel;
  /** The bound approval card, when the item is an approval. */
  approval?: ReactNode;
  needsYou: number;
  onOpen(): void;
  onOpenInbox(): void;
  onDismiss(): void;
}) {
  const pill = inboxPill(row.item.kind);
  return <section role="status" aria-label={`${row.item.title}: ${PILL_LABEL[pill]}`} data-testid="agent-toast"
    className="pointer-events-auto flex w-[360px] flex-col gap-2 rounded-xl border p-3 shadow-lg"
    style={{ background: "var(--bg-overlay, var(--card))", color: "var(--text-primary, var(--foreground))", borderColor: "var(--border-default, var(--border))" }}>
    <div className="flex items-center gap-2 text-xs" style={muted}>
      <span className="min-w-0 flex-1 truncate">{rowSubtitle(row.item, row.computerName)}</span>
      <span className="rounded px-1.5 py-0.5 text-[11px] font-medium" style={PILL_STYLE[pill]}>{PILL_LABEL[pill]}</span>
      <button type="button" aria-label="Dismiss" className="px-1" onClick={onDismiss}>×</button>
    </div>
    {approval ?? (row.item.preview ? <p className="line-clamp-2 text-xs">{row.item.preview}</p> : null)}
    <div className="flex items-center gap-2">
      <button type="button" className="rounded-md border px-2.5 py-1 text-xs font-medium" style={{ borderColor: "var(--border-subtle, var(--border))" }} onClick={onOpen}>Review</button>
      <button type="button" className="ml-auto text-[11px] underline" style={muted} onClick={onOpenInbox}>Open the inbox · {needsYou}</button>
    </div>
  </section>;
}
