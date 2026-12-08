import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { BrainClient } from "./brain-client.js";
import { shiftDate } from "./brain-format.js";
import { MONTHS, monthGrid } from "./month-grid.js";

const WEEKDAYS = ["M", "T", "W", "T", "F", "S", "S"];
const DAILY_NOTE = /^(\d{4}-\d{2}-\d{2})\.md$/i;
/** Tree pages read for marks; a vault with more daily notes shows the first two pages' marks only. */
const MAX_TREE_PAGES = 2;

function dayLabel(date: string, marks: ReadonlySet<string>, today: string): string {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return `${day} ${MONTHS[month - 1]} ${year}${marks.has(date) ? ", has a note" : ""}${date === today ? ", today" : ""}`;
}

/** Dates that have a `Daily/YYYY-MM-DD.md` note, from at most two vault tree pages. Never guessed. */
function useDailyMarks(client: Pick<BrainClient, "vault">, changeSeq: number): ReadonlySet<string> {
  const [marks, setMarks] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const found = new Set<string>();
      let cursor: string | undefined;
      for (let page = 0; page < MAX_TREE_PAGES; page++) {
        const result = await client.vault.tree("Daily", cursor);
        for (const entry of result.entries) {
          const match = entry.kind === "note" ? DAILY_NOTE.exec(entry.name) : null;
          if (match) found.add(match[1]!);
        }
        if (!result.nextCursor) break;
        cursor = result.nextCursor;
      }
      if (!cancelled) setMarks(found);
    })().catch((error: unknown) => {
      // Marks are a hint: without them the calendar still opens any day.
      console.debug("[brain] daily marks unavailable:", error instanceof Error ? error.name : typeof error);
    });
    return () => { cancelled = true; };
  }, [client, changeSeq]);
  return marks;
}

const KEY_STEP: Readonly<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

export interface MonthCalendarProps {
  client: Pick<BrainClient, "vault">;
  /** The open day. */
  date: string;
  today: string;
  /** Bumps on note changes, so a new daily note gets its mark. */
  changeSeq: number;
  onPick(date: string): void;
}

/**
 * The month beside the daily note (Figma A3): days with a daily note are marked, today is ringed,
 * the open day is filled. A roving-focus grid: arrows move (across months), Enter or Space opens.
 * The host keys it by the open date, so focus starts on that day.
 */
export function MonthCalendar({ client, date, today, changeSeq, onPick }: MonthCalendarProps) {
  const marks = useDailyMarks(client, changeSeq);
  const [focused, setFocused] = useState(date);
  const [hasFocus, setHasFocus] = useState(false);
  const gridRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!hasFocus) return;
    gridRef.current?.querySelector<HTMLButtonElement>(`[data-date="${focused}"]`)?.focus();
  }, [focused, hasFocus]);

  const grid = monthGrid(focused);
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, day: string) => {
    const step = KEY_STEP[event.key];
    if (step !== undefined) {
      event.preventDefault();
      setHasFocus(true);
      setFocused(shiftDate(day, step));
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onPick(day);
    }
  };
  return (
    <section className="mxb-cal" aria-label={grid.label}>
      <h3 className="mxb-cal__title">{grid.label}</h3>
      <div className="mxb-cal__grid" role="grid" aria-label={grid.label} ref={gridRef}>
        <div className="mxb-cal__row" role="row">
          {WEEKDAYS.map((weekday, index) => <span key={index} className="mxb-cal__weekday" role="columnheader" aria-hidden="true">{weekday}</span>)}
        </div>
        <div className="mxb-cal__days" role="row">
          {grid.cells.map((day, index) => day === null ? <span key={`pad-${index}`} className="mxb-cal__pad" /> : (
            <button
              key={day} type="button" role="gridcell" data-date={day}
              className={`mxb-cal__day${day === date ? " is-open" : ""}${marks.has(day) ? " has-note" : ""}`}
              data-today={day === today ? "true" : undefined}
              aria-selected={day === date} aria-label={dayLabel(day, marks, today)}
              tabIndex={day === focused ? 0 : -1}
              onFocus={() => setHasFocus(true)} onBlur={() => setHasFocus(false)}
              onClick={() => onPick(day)} onKeyDown={(event) => onKeyDown(event, day)}>
              {Number(day.slice(8))}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
