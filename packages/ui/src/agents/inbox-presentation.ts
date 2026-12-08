import type { CSSProperties } from "react";
import type { ActivityInboxItem, InboxPill } from "@matrix-os/contracts/agents-orchestration";

export const PILL_LABEL: Record<InboxPill, string> = {
  needs_you: "Needs you", failed: "Failed", stalled: "Stalled", done: "Done", info: "Info",
};
export const PILL_STYLE: Record<InboxPill, CSSProperties> = {
  needs_you: { color: "#C2410C", background: "rgba(234, 88, 12, 0.10)" },
  failed: { color: "#B91C1C", background: "rgba(220, 38, 38, 0.10)" },
  stalled: { color: "#A16207", background: "rgba(202, 138, 4, 0.12)" },
  done: { color: "#15803D", background: "rgba(22, 163, 74, 0.10)" },
  info: { color: "var(--text-secondary, var(--muted-foreground))", background: "var(--bg-sunken, var(--muted))" },
};
export const DOT: Record<InboxPill, string> = { needs_you: "#EA580C", failed: "#DC2626", stalled: "#CA8A04", done: "#16A34A", info: "#9CA3AF" };

export function rowSubtitle(item: ActivityInboxItem, computerName: string): string {
  return [item.title, item.harness, computerName].filter(Boolean).join(" · ");
}

