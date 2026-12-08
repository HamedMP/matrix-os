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
  start(proposal: Proposal): void;
  /** Takes back the newest pending Decline. */
  undo(): void;
}

interface PendingDecline {
  proposal: Proposal;
  timer: ReturnType<typeof setTimeout>;
}

export function usePendingDeclines(onDecline: CalendarStore["dismissProposal"]): PendingDeclines {
  const [declining, setDeclining] = useState<string[]>([]);
  const pending = useRef<PendingDecline[]>([]);
  const onDeclineRef = useRef(onDecline);
  useEffect(() => { onDeclineRef.current = onDecline; }, [onDecline]);
  useEffect(() => {
    return () => {
      for (const { proposal, timer } of pending.current.splice(0)) {
        clearTimeout(timer);
        void onDeclineRef.current(proposal);
      }
    };
  }, []);

  const start = useCallback((proposal: Proposal) => {
    const { id } = proposal;
    if (pending.current.some((entry) => entry.proposal.id === id)) return;
    // A later Assistant answer can replace the proposal before the Undo window closes.
    const timer = setTimeout(() => {
      pending.current = pending.current.filter((entry) => entry.proposal.id !== id);
      void onDeclineRef.current(proposal);
      setDeclining((list) => list.filter((proposalId) => proposalId !== id));
    }, DECLINE_UNDO_MS);
    pending.current.push({ proposal, timer });
    setDeclining((list) => [...list, id]);
  }, []);

  const undo = useCallback(() => {
    const latest = pending.current.pop();
    if (!latest) return;
    clearTimeout(latest.timer);
    setDeclining((list) => list.filter((id) => id !== latest.proposal.id));
  }, []);

  return { declining, start, undo };
}
