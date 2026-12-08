/**
 * Declines waiting out their Undo window (spec 2788 §4: Decline waits 5 s with
 * Undo). Owned by the Calendar app, not the Today home, so switching to Week
 * keeps each pending Decline and its Undo for the full window. Each proposal
 * has its own timer; a second Decline never cancels the first; leaving the app
 * applies what is still pending (no Undo was chosen).
 */
import { useCallback, useEffect, useRef, useState } from "react";

/** How long a Decline can be undone before the proposal is dismissed. */
export const DECLINE_UNDO_MS = 5_000;

export interface PendingDeclines {
  /** Proposal ids declined and still undoable, oldest first. */
  declining: string[];
  start(proposalId: string): void;
  /** Takes back the newest pending Decline. */
  undo(): void;
}

export function usePendingDeclines(onDecline: (proposalId: string) => void): PendingDeclines {
  const [declining, setDeclining] = useState<string[]>([]);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const onDeclineRef = useRef(onDecline);
  useEffect(() => { onDeclineRef.current = onDecline; }, [onDecline]);
  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const [proposalId, timer] of pending) { clearTimeout(timer); onDeclineRef.current(proposalId); }
      pending.clear();
    };
  }, []);

  const start = useCallback((proposalId: string) => {
    if (timers.current.has(proposalId)) return;
    timers.current.set(proposalId, setTimeout(() => {
      timers.current.delete(proposalId);
      setDeclining((list) => list.filter((id) => id !== proposalId));
      onDeclineRef.current(proposalId);
    }, DECLINE_UNDO_MS));
    setDeclining((list) => [...list, proposalId]);
  }, []);

  const undo = useCallback(() => {
    setDeclining((list) => {
      const proposalId = list.at(-1);
      if (proposalId === undefined) return list;
      clearTimeout(timers.current.get(proposalId));
      timers.current.delete(proposalId);
      return list.slice(0, -1);
    });
  }, []);

  return { declining, start, undo };
}
