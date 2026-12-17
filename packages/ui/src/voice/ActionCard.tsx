"use client";

import { useEffect } from "react";
import { AlertTriangle } from "lucide-react";
import type { TalkChip, TalkConfirmation, TalkState } from "./talk-model.js";

const VISIBLE_CHIPS = 3;

/** "Opened terminal · build-server" (24.3): from canonical tool events only; never from speech. */
export function ActionChips({ chips }: { chips: readonly TalkChip[] }) {
  if (chips.length === 0) return null;
  return <ul className="matrix-talk-chips" aria-label="What Matrix is doing">
    {chips.slice(-VISIBLE_CHIPS).map((chip) => (
      <li key={chip.chipId} data-status={chip.status}>
        <span className="sr-only">{chip.status === "started" ? "In progress: " : chip.status === "done" ? "Done: " : "Failed: "}</span>
        {chip.label}{chip.computer ? ` · ${chip.computer}` : ""}
      </li>
    ))}
  </ul>;
}

const RESULT_COPY: Partial<Record<NonNullable<TalkState["confirmationResult"]>["outcome"], string>> = {
  already_answered: "Already answered.",
  expired: "No answer in 30 seconds. It's waiting in your inbox.",
  needs_tap: "Tap to confirm this one.",
};

/**
 * The risky-action card (24.3, TK-8): names the action and its computer; a spoken
 * "yes"/"cancel" (matched by the gateway) or a tap answers it. Falls back to the
 * inbox after its window.
 */
export function ConfirmationCard({ confirmation, result, onAnswer, onExpire }: {
  confirmation: TalkConfirmation | null;
  result: TalkState["confirmationResult"];
  onAnswer: (confirmationId: string, decision: "approve" | "cancel") => void;
  onExpire: (confirmationId: string) => void;
}) {
  const id = confirmation?.confirmationId;
  const expiresInMs = confirmation?.expiresInMs;
  useEffect(() => {
    if (!id || expiresInMs === undefined) return;
    const timer = setTimeout(() => onExpire(id), expiresInMs);
    return () => clearTimeout(timer);
  }, [expiresInMs, id, onExpire]);
  const resultCopy = result ? RESULT_COPY[result.outcome] : undefined;
  if (!confirmation) {
    return resultCopy ? <p role="status" className="matrix-talk-result">{resultCopy}</p>
      : result?.outcome === "approved" ? <p role="status" className="matrix-talk-result matrix-talk-accepted">Done.</p> : null;
  }
  const title = confirmation.computer && !confirmation.label.includes(confirmation.computer)
    ? `${confirmation.label.replace(/\?$/, "")} on ${confirmation.computer}?` : confirmation.label;
  // A non-modal <dialog>: talk and the page stay usable while the question waits.
  return <dialog open aria-label={title} className="matrix-talk-confirm" data-destructive={confirmation.destructive || undefined}>
    <p className="matrix-talk-confirm-title"><AlertTriangle size={14} aria-hidden="true" />{title}</p>
    <div className="matrix-talk-confirm-row">
      <span className="matrix-talk-confirm-hint">Say “yes” or “cancel”, or tap.{resultCopy ? ` ${resultCopy}` : ""}</span>
      <button type="button" className="matrix-talk-confirm-cancel" onClick={() => onAnswer(confirmation.confirmationId, "cancel")}>Cancel</button>
      <button type="button" className="matrix-talk-confirm-primary" onClick={() => onAnswer(confirmation.confirmationId, "approve")}>{confirmation.actionLabel}</button>
    </div>
  </dialog>;
}
