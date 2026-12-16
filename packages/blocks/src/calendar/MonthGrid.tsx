/** A month of day buttons, Monday first, shared by calendar.month and the date input. */
import type { CSSProperties } from "react";
import { dayNumber, longDay, monthGrid, monthTitle, weekdayLetters, WEEKDAY_KEYS, type Zone } from "./dates.js";
import { label } from "../styles.js";

const DOTS = ["first", "second", "third"] as const;

const navButton: CSSProperties = {
  minWidth: 44,
  minHeight: 44,
  background: "transparent",
  border: 0,
  borderRadius: "var(--r2)",
  color: "var(--tx)",
  font: "inherit",
  fontSize: 18,
  cursor: "pointer",
};

export interface MonthGridProps {
  /** First day of the month shown, `yyyy-MM-dd`. */
  start: string;
  zone: Zone;
  /** Marked as today with `aria-current="date"`. */
  today?: string | null;
  /** Marked as chosen with `aria-pressed`. */
  selected?: string | null;
  /** Event count per day; days with events get dots. */
  counts?: ReadonlyMap<string, number>;
  onPick: (day: string) => void;
  onMove: (months: number) => void;
}

function dayLabel(day: string, zone: Zone, count: number): string {
  if (count === 0) return longDay(day, zone);
  return `${longDay(day, zone)}, ${count} ${count === 1 ? "event" : "events"}`;
}

export function MonthGrid({ start, zone, today, selected, counts, onPick, onMove }: MonthGridProps) {
  const weeks = monthGrid(start);
  const letters = weekdayLetters(zone);
  return (
    <div style={{ display: "grid", gap: "var(--space)" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space)" }}>
        <h3 style={{ margin: 0, fontSize: 16, fontWeight: 400 }}>{monthTitle(start, zone)}</h3>
        <span style={{ display: "flex" }}>
          <button type="button" aria-label="Previous month" style={navButton} onClick={() => onMove(-1)}>‹</button>
          <button type="button" aria-label="Next month" style={navButton} onClick={() => onMove(1)}>›</button>
        </span>
      </div>
      <div role="grid" aria-label={monthTitle(start, zone)} style={{ display: "grid", gap: 2 }}>
        <div role="row" style={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))" }}>
          {WEEKDAY_KEYS.map((weekday, index) => (
            <span key={weekday} role="columnheader" style={{ ...label, fontSize: 11, textAlign: "center" }}>{letters[index]}</span>
          ))}
        </div>
        {weeks.map((week) => (
          <div key={week[0]!.key + week[6]!.key} role="row" style={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))" }}>
            {week.map(({ key, day }) => {
              if (!day) return <span key={key} aria-hidden />;
              const count = Math.min(counts?.get(day) ?? 0, 99);
              const isToday = day === today;
              const isSelected = day === selected;
              return (
                <span key={day} role="gridcell" style={{ display: "grid" }}>
                  <button
                    type="button"
                    aria-label={dayLabel(day, zone, count)}
                    aria-current={isToday ? "date" : undefined}
                    aria-pressed={selected === undefined ? undefined : isSelected}
                    onClick={() => onPick(day)}
                    style={{
                      minHeight: 44,
                      minWidth: 0,
                      display: "grid",
                      placeItems: "center",
                      alignContent: "center",
                      gap: 2,
                      background: isSelected ? "var(--tx)" : "transparent",
                      color: isSelected ? "var(--bg)" : "var(--tx)",
                      border: isToday && !isSelected ? "1px solid var(--ln2)" : 0,
                      borderRadius: 22,
                      font: "inherit",
                      fontSize: 13,
                      fontVariantNumeric: "tabular-nums",
                      cursor: "pointer",
                    }}
                  >
                    {dayNumber(day)}
                    <span aria-hidden style={{ display: "flex", gap: 2, height: 4 }}>
                      {DOTS.slice(0, count).map((dot) => (
                        <span key={dot} style={{ width: 4, height: 4, borderRadius: 2, background: "var(--ac)" }} />
                      ))}
                    </span>
                  </button>
                </span>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
