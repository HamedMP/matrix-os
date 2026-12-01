/**
 * A side sheet laid over the calendar for the composer and the agent. It is
 * transient, so it covers the grid instead of taking a column from it: the
 * grid keeps its width when it opens (UX guide rule 3). It is not modal; the
 * grid behind stays usable, which the composer needs to apply proposals.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

export interface CalendarSheetProps {
  label: string;
  children: ReactNode;
}

export function CalendarSheet({ label, children }: CalendarSheetProps) {
  const sheetRef = useRef<HTMLElement | null>(null);
  // Read on the first render, before the composer's title takes focus in the commit.
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null));

  // Focus goes back to the control that opened the sheet when it closes.
  useLayoutEffect(() => {
    const sheet = sheetRef.current;
    return () => {
      const active = document.activeElement;
      const focusLeft = !active || active === document.body || Boolean(sheet?.contains(active));
      if (focusLeft && opener?.isConnected) opener.focus();
    };
  }, [opener]);

  // Keyboard users land in the sheet when it opens or switches between composer and agent,
  // unless something inside already took focus (the composer focuses its title).
  useEffect(() => {
    const sheet = sheetRef.current;
    if (sheet && !sheet.contains(document.activeElement)) sheet.focus({ preventScroll: true });
  }, [label]);

  return (
    <aside ref={sheetRef} className="cal-sheet" aria-label={label} tabIndex={-1}>
      {children}
    </aside>
  );
}
