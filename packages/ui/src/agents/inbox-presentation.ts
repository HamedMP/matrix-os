import type { CSSProperties } from "react";
import type { ActivityInboxItem, InboxPill } from "@matrix-os/contracts/agents-orchestration";

export const PILL_LABEL: Record<InboxPill, string> = {
  needs_you: "Needs you", failed: "Failed", stalled: "Stalled", done: "Done", info: "Info",
};
export const PILL_STYLE: Record<InboxPill, CSSProperties> = {
  needs_you: { color: "var(--studio-tint-text-needs-you, var(--foreground))", background: "var(--studio-tint-needs-you, var(--muted))" },
  failed: { color: "var(--studio-tint-text-failed, var(--foreground))", background: "var(--studio-tint-failed, var(--muted))" },
  stalled: { color: "var(--studio-tint-text-needs-you, var(--foreground))", background: "var(--studio-tint-needs-you, var(--muted))" },
  done: { color: "var(--studio-tint-text-done, var(--foreground))", background: "var(--studio-tint-done, var(--muted))" },
  info: { color: "var(--studio-text-muted, var(--muted-foreground))", background: "var(--studio-surface-sunken, var(--muted))" },
};
export const DOT: Record<InboxPill, string> = {
  needs_you: "var(--studio-status-needs-you, #ea580c)", failed: "var(--studio-status-failed, #dc2626)",
  stalled: "var(--studio-status-needs-you, #ea580c)", done: "var(--studio-status-done, #16a34a)",
  info: "var(--studio-status-idle, #9ca3af)",
};

export function rowSubtitle(item: ActivityInboxItem, computerName: string): string {
  return [item.title, item.harness, computerName].filter(Boolean).join(" · ");
}
