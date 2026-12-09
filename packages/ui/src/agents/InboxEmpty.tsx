import { CheckCheck } from "lucide-react";
import { InboxCoverage } from "./InboxCoverage.js";
import type { ComputerInboxState, InboxSummary } from "./inbox-model.js";
import { inboxErrorCopy } from "./inbox-model.js";
import { border, muted } from "./agent-styles.js";

/**
 * INB-5 empty and partial states (3c.4, L6.1). "All caught up" only when every
 * reachable computer answered with nothing; otherwise name who did not answer.
 */
export function InboxEmpty({ summary, computers, onRetry, onOpenComputers }: {
  summary: InboxSummary;
  computers?: readonly ComputerInboxState[];
  onRetry(computerId?: string): void;
  onOpenComputers?: () => void;
}) {
  if (summary.kind === "items") return null;
  if (summary.kind === "loading") {
    return <div role="status" aria-live="polite" className="agents-skeleton flex flex-col gap-2 p-4" data-testid="agents-inbox-loading">
      <span className="sr-only">Loading activity</span>
    </div>;
  }
  if (summary.kind === "error") {
    return <div role="alert" className="flex flex-col items-center gap-2 p-10 text-center">
      <p className="text-sm font-medium">{inboxErrorCopy(summary.code)}</p>
      <button type="button" className="rounded-md border px-3 py-1 text-xs" style={border} onClick={() => onRetry()}>Retry</button>
    </div>;
  }
  if (summary.kind === "partial") {
    if (computers) return <InboxCoverage computers={computers} answered={summary.answered} onRetry={onRetry} onOpenComputers={onOpenComputers} />;
    const names = summary.unreachable.join(", ");
    return <div role="status" className="flex flex-col items-center gap-2 p-10 text-center" data-testid="agents-inbox-partial">
      <p className="text-sm font-medium">Caught up on {summary.answered} of {summary.total} computers</p>
      <p className="text-xs" style={muted}>{names} {summary.unreachable.length === 1 ? "is" : "are"} unreachable</p>
      <button type="button" className="rounded-md border px-3 py-1 text-xs" style={border} onClick={() => onRetry()}>Retry</button>
    </div>;
  }
  return <div role="status" className="flex flex-col items-center gap-2 px-4 py-10 text-center" data-testid="agents-inbox-caught-up">
    <CheckCheck aria-hidden="true" size={20} />
    <p className="text-[13px] font-medium leading-[18px]">You're all caught up</p>
    <p className="w-[210px] max-w-full text-xs leading-4" style={muted}>Approvals, finished runs, and rabbit updates appear here.</p>
  </div>;
}
