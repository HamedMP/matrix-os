import { CheckCheck } from "lucide-react";
import type { InboxSummary } from "./inbox-model.js";
import { inboxErrorCopy } from "./inbox-model.js";

const muted = { color: "var(--studio-text-muted, var(--muted-foreground))" };

/**
 * INB-5 empty and partial states (3c.4, L6.1). "All caught up" only when every
 * reachable computer answered with nothing; otherwise name who did not answer.
 */
export function InboxEmpty({ summary, onRetry }: { summary: InboxSummary; onRetry(): void }) {
  if (summary.kind === "items") return null;
  if (summary.kind === "loading") {
    return <div role="status" aria-live="polite" className="agents-skeleton flex flex-col gap-2 p-4" data-testid="agents-inbox-loading">
      <span className="sr-only">Loading activity</span>
    </div>;
  }
  if (summary.kind === "error") {
    return <div role="alert" className="flex flex-col items-center gap-2 p-10 text-center">
      <p className="text-sm font-medium">{inboxErrorCopy(summary.code)}</p>
      <button type="button" className="rounded-md border px-3 py-1 text-xs" style={{ borderColor: "var(--border-subtle, var(--border))" }} onClick={onRetry}>Retry</button>
    </div>;
  }
  if (summary.kind === "partial") {
    const names = summary.unreachable.join(", ");
    return <div role="status" className="flex flex-col items-center gap-2 p-10 text-center" data-testid="agents-inbox-partial">
      <p className="text-sm font-medium">Caught up on {summary.answered} of {summary.total} computers</p>
      <p className="text-xs" style={muted}>{names} {summary.unreachable.length === 1 ? "is" : "are"} unreachable</p>
      <button type="button" className="rounded-md border px-3 py-1 text-xs" style={{ borderColor: "var(--border-subtle, var(--border))" }} onClick={onRetry}>Retry</button>
    </div>;
  }
  return <div role="status" className="flex flex-col items-center gap-2 p-10 text-center" data-testid="agents-inbox-caught-up">
    <CheckCheck aria-hidden="true" size={16} />
    <p className="text-sm font-medium">You're all caught up</p>
    <p className="max-w-56 text-xs" style={muted}>
      Agents waiting on you, finished work and rabbit tasks show up here. Running agents stay on their rows.
    </p>
  </div>;
}
