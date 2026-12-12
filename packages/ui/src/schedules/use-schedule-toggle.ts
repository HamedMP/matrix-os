import { useRef, useState } from "react";
import { ScheduleConflictError, type Schedule, type ScheduleClient } from "@matrix-os/contracts/schedules";

export interface ScheduleToggle {
  /** The server's last word. */
  confirmed: Schedule;
  /** The person's last choice; what the switch shows. */
  enabled: boolean;
  /** Someone else changed it first; the person picks theirs or keeps theirs. */
  conflict: Schedule | null;
  /** A save failed for another reason and the switch rolled back. */
  failed: boolean;
  toggle: (enabled: boolean) => void;
  keepMine: () => void;
  takeTheirs: () => void;
}

/**
 * One schedule's on/off switch, shared by Studio Schedules (3e.2) and Simple Automations (31.2).
 * Only one save runs at a time; when it returns, the latest choice is sent on the revision that came
 * back, so quick toggles never race each other or look like someone else's change. A failed save rolls
 * back to the confirmed value; a real conflict keeps the person's choice visible.
 */
export function useScheduleToggle(client: ScheduleClient, initial: Schedule): ScheduleToggle {
  const [confirmed, setConfirmed] = useState(initial);
  const [enabled, setEnabled] = useState(initial.enabled);
  const [conflict, setConflict] = useState<Schedule | null>(null);
  const [failed, setFailed] = useState(false);
  const confirmedRef = useRef(initial);
  const desiredRef = useRef(initial.enabled);
  const saving = useRef(false);

  const pump = async () => {
    if (saving.current) return;
    saving.current = true;
    try {
      while (desiredRef.current !== confirmedRef.current.enabled) {
        const saved = await client.setEnabled(confirmedRef.current.id, { enabled: desiredRef.current, baseRevision: confirmedRef.current.revision });
        confirmedRef.current = saved;
        setConfirmed(saved);
      }
    } catch (failure: unknown) {
      if (failure instanceof ScheduleConflictError) {
        setConflict(failure.current);
      } else {
        console.warn("[schedules] toggle failed", failure instanceof Error ? failure.name : "UnknownError");
        desiredRef.current = confirmedRef.current.enabled;
        setEnabled(confirmedRef.current.enabled);
        setFailed(true);
      }
    } finally {
      saving.current = false;
    }
  };

  return {
    confirmed, enabled, conflict, failed,
    toggle(next) {
      desiredRef.current = next;
      setEnabled(next);
      setFailed(false);
      if (!conflict) void pump();
    },
    keepMine() {
      if (!conflict) return;
      confirmedRef.current = conflict;
      setConfirmed(conflict);
      setConflict(null);
      void pump();
    },
    takeTheirs() {
      if (!conflict) return;
      confirmedRef.current = conflict;
      desiredRef.current = conflict.enabled;
      setConfirmed(conflict);
      setEnabled(conflict.enabled);
      setConflict(null);
    },
  };
}
