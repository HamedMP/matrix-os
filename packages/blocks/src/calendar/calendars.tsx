/** calendar.month and calendar.week. The shown period follows the bound anchor; nothing reads the device clock. */
import { useState, type CSSProperties } from "react";
import { calendarMonthManifest, calendarWeekManifest } from "../manifests/calendar.js";
import { defineBlock } from "../manifest.js";
import { rowKey, rowsOf } from "../format.js";
import { label, quiet, surface } from "../styles.js";
import { useBlockTheme } from "../theme.js";
import { colorFor, text } from "../values.js";
import { addDays, dayOf, minutesOf, monthStart, monthTitle, shortDay, weekStart, type Zone } from "./dates.js";
import { MonthGrid } from "./MonthGrid.js";

const MAX_EVENTS = 500;
const HOUR_PX = 40;

/** Navigation offset that resets when the anchor moves, without an effect. */
function useOffset(base: string | null): [number, (delta: number) => void] {
  const [nav, setNav] = useState<{ base: string | null; offset: number }>({ base, offset: 0 });
  const offset = nav.base === base ? nav.offset : 0;
  return [offset, (delta) => setNav({ base, offset: offset + delta })];
}

function firstDay(anchor: unknown, rows: Record<string, unknown>[], field: string, zone: Zone): string | null {
  return dayOf(anchor, zone) ?? rows.map((row) => dayOf(row[field], zone)).find((day): day is string => day !== null) ?? null;
}

export const calendarMonth = defineBlock({
  manifest: calendarMonthManifest,
  Component: ({ props, data, emit }) => {
    const theme = useBlockTheme();
    const rows = rowsOf(data.events, MAX_EVENTS);
    const today = dayOf(data.anchor, theme);
    const base = firstDay(data.anchor, rows, props.date, theme);
    const [offset, move] = useOffset(base);
    if (!base) return <p style={{ ...surface, ...quiet }}>No dates yet</p>;
    const counts = new Map<string, number>();
    for (const row of rows) {
      const day = dayOf(row[props.date], theme);
      if (day) counts.set(day, (counts.get(day) ?? 0) + 1);
    }
    return (
      <section aria-label={props.label || "Month"} style={surface}>
        <MonthGrid start={monthStart(base, offset)} zone={theme} today={today} counts={counts} onPick={(date) => emit("daySelect", { date })} onMove={move} />
      </section>
    );
  },
});

interface Placed {
  row: Record<string, unknown>;
  key: string;
  title: string;
  from: number;
  to: number;
  color: string;
}

function clock(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

const navButton: CSSProperties = { minWidth: 44, minHeight: 44, background: "transparent", border: 0, borderRadius: "var(--r2)", color: "var(--tx)", font: "inherit", fontSize: 18, cursor: "pointer" };

export const calendarWeek = defineBlock({
  manifest: calendarWeekManifest,
  Component: ({ node, props, data, emit }) => {
    const theme = useBlockTheme();
    const rows = rowsOf(data.events, MAX_EVENTS);
    const base = firstDay(data.anchor, rows, props.start, theme);
    const [offset, move] = useOffset(base);
    if (!base) return <p style={{ ...surface, ...quiet }}>No dates yet</p>;
    const monday = addDays(weekStart(base), offset * 7);
    const days = Array.from({ length: props.days }, (_, index) => addDays(monday, index));
    const byDay = new Map<string, Placed[]>(days.map((day) => [day, []]));
    rows.forEach((row, index) => {
      const day = dayOf(row[props.start], theme);
      const from = minutesOf(row[props.start], theme);
      const list = day ? byDay.get(day) : undefined;
      if (!list || from === null) return;
      const end = minutesOf(row[props.end], theme);
      const to = end !== null && end > from && dayOf(row[props.end], theme) === day ? end : Math.min(from + 30, 24 * 60);
      const title = text(row[props.title], 80);
      list.push({ row, key: rowKey(row, index), title, from, to, color: colorFor(props.group ? text(row[props.group], 40) : title) });
    });
    const placed = [...byDay.values()].flat();
    const firstHour = placed.length ? Math.min(...placed.map((event) => Math.floor(event.from / 60))) : 9;
    const lastHour = Math.max(placed.length ? Math.max(...placed.map((event) => Math.ceil(event.to / 60))) : 17, firstHour + 4);
    const hours = Array.from({ length: Math.min(lastHour, 24) - firstHour }, (_, index) => firstHour + index);
    const height = hours.length * HOUR_PX;
    const selectable = Boolean(node.actions?.eventSelect);
    return (
      <section aria-label={props.label || "Week"} style={{ ...surface, display: "grid", gap: "var(--space)" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 400 }}>{monthTitle(monday, theme)}</h3>
          <span style={{ display: "flex" }}>
            <button type="button" aria-label="Previous week" style={navButton} onClick={() => move(-1)}>‹</button>
            <button type="button" aria-label="Next week" style={navButton} onClick={() => move(1)}>›</button>
          </span>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: `28px repeat(${days.length}, minmax(0, 1fr))`, gap: 4, overflowX: "auto" }}>
          <div aria-hidden style={{ position: "relative", height: height + 24 }}>
            {hours.map((hour, index) => (
              <span key={hour} style={{ ...label, fontSize: 11, position: "absolute", top: 24 + index * HOUR_PX - 6 }}>{hour}</span>
            ))}
          </div>
          {days.map((day) => (
            <div key={day} style={{ display: "grid", gridTemplateRows: "24px auto", minWidth: 0 }}>
              <span aria-hidden style={{ ...label, fontSize: 12 }}>{shortDay(day, theme)}</span>
              <ul aria-label={shortDay(day, theme)} style={{ listStyle: "none", margin: 0, padding: 0, position: "relative", height, borderInlineStart: "1px solid var(--ln)" }}>
                {(byDay.get(day) ?? []).map((event) => {
                  const top = ((event.from - firstHour * 60) / 60) * HOUR_PX;
                  const style: CSSProperties = {
                    position: "absolute",
                    insetInline: 2,
                    top: Math.max(top, 0),
                    minHeight: Math.max(((event.to - event.from) / 60) * HOUR_PX, 20),
                    padding: "2px 6px",
                    borderRadius: "var(--r1)",
                    background: event.color,
                    color: "var(--bg)",
                    border: 0,
                    font: "inherit",
                    fontSize: 12,
                    textAlign: "start",
                    overflow: "hidden",
                    boxSizing: "border-box",
                  };
                  const name = `${event.title}, ${clock(event.from)} to ${clock(event.to)}`;
                  return (
                    <li key={event.key}>
                      {selectable ? (
                        <button type="button" aria-label={name} style={{ ...style, cursor: "pointer" }} onClick={() => emit("eventSelect", { row: event.row })}>{event.title}</button>
                      ) : (
                        <span title={name} style={{ ...style, display: "block" }}>{event.title}</span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      </section>
    );
  },
});
