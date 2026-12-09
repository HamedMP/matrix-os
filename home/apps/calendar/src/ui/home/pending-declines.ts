/**
 * Declines waiting out their Undo window (spec 2788 §4: Decline waits 5 s with
 * Undo). Owned by the Calendar app, not the Today home, so switching to Week
 * keeps each pending Decline and its Undo for the full window. Each proposal
 * has its own timer; a second Decline never cancels the first; leaving the app
 * applies what is still pending (no Undo was chosen).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { CalendarStore, Proposal } from "../../model";

/** How long a Decline can be undone before the proposal is dismissed. */
export const DECLINE_UNDO_MS = 5_000;

export interface PendingDeclines {
  /** Proposal ids declined and still undoable, oldest first. */
  declining: string[];
  limitReached: boolean;
  start(proposal: Proposal): void;
  /** Takes back the newest pending Decline. */
  undo(): void;
}

interface PendingDecline {
  proposal: Proposal;
  timer: ReturnType<typeof setTimeout>;
}

export function usePendingDeclines({ dismissProposal, reserveDecline, undoDecline }: Pick<CalendarStore, "dismissProposal" | "reserveDecline" | "undoDecline">): PendingDeclines {
  const [declining, setDeclining] = useState<string[]>([]);
  const [limitReached, setLimitReached] = useState(false);
  const pending = useRef<PendingDecline[]>([]);
  useEffect(() => {
    return () => {
      for (const { proposal, timer } of pending.current.splice(0)) {
        clearTimeout(timer);
        void dismissProposal(proposal);
      }
    };
  }, [dismissProposal]);

  const start = useCallback((proposal: Proposal) => {
    const { id } = proposal;
    if (pending.current.some((entry) => entry.proposal.id === id)) return;
    const reserved = reserveDecline(proposal);
    setLimitReached(!reserved);
    if (!reserved) return;
    // A later Assistant answer can replace the proposal before the Undo window closes.
    const timer = setTimeout(() => {
      pending.current = pending.current.filter((entry) => entry.proposal.id !== id);
      void dismissProposal(proposal);
      setDeclining((list) => list.filter((proposalId) => proposalId !== id));
    }, DECLINE_UNDO_MS);
    pending.current.push({ proposal, timer });
    setDeclining((list) => [...list, id]);
  }, [dismissProposal, reserveDecline]);

  const undo = useCallback(() => {
    const latest = pending.current.pop();
    if (!latest) return;
    clearTimeout(latest.timer);
    undoDecline(latest.proposal.id);
    setLimitReached(false);
    setDeclining((list) => list.filter((id) => id !== latest.proposal.id));
  }, [undoDecline]);

  return { declining, limitReached, start, undo };
}
