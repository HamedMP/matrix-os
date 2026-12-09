import { useEffect, useState } from "react";
import type { RabbitRoutineBlock, RabbitRoutineSummary, RabbitSummary } from "@matrix-os/contracts/rabbits";
import { RabbitAvatar } from "../RabbitAvatar.js";
import { LoadError } from "../LoadError.js";
import { RabbitsClientError, type RabbitsClient } from "../rabbits-client.js";

/** R.7 draws the day from 06:00 to 05:59, so the small hours sit at the end of the track. */
const DAY_START_MINUTE = 6 * 60;
const dayOffset = (minute: number) => (minute - DAY_START_MINUTE + 1440) % 1440;

export function today(tz: string): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date())
    .map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
/** "Tuesday" for a calendar date (the date itself has no time zone: read it at noon UTC). */
function weekday(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, { weekday: "long", timeZone: "UTC" });
}

function shift(date: string, days: number): string {
  const at = new Date(`${date}T12:00:00.000Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

/** R.7 Daily routine: each rabbit's routines laid out on the day, in the owner's time zone. */
export function DailyRoutine({ client, rabbits, onBack, timeZone }: {
  client: RabbitsClient; rabbits: readonly RabbitSummary[]; onBack: () => void; timeZone?: string;
}) {
  const tz = timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [date, setDate] = useState(() => today(tz));
  const [blocks, setBlocks] = useState<RabbitRoutineBlock[] | null>(null);
  const [frequent, setFrequent] = useState<RabbitRoutineSummary[]>([]);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setBlocks(null);
    setFrequent([]);
    client.routineDay(date, tz).then(
      (day) => { if (!cancelled) { setBlocks(day.blocks); setFrequent(day.frequent); setFailed(false); } },
      (error: unknown) => {
        console.warn("[rabbits] routine unavailable", error instanceof RabbitsClientError ? error.code : "UnknownError");
        if (!cancelled) setFailed(true);
      },
    );
    return () => { cancelled = true; };
  }, [client, date, tz, attempt]);
  const time = (at: string) => new Date(at).toLocaleTimeString(undefined, { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const byRabbit = new Map<string, RabbitRoutineBlock[]>();
  for (const block of blocks ?? []) byRabbit.set(block.rabbitId, [...(byRabbit.get(block.rabbitId) ?? []), block]);
  const frequentBy = new Map<string, RabbitRoutineSummary[]>();
  for (const entry of frequent) frequentBy.set(entry.rabbitId, [...(frequentBy.get(entry.rabbitId) ?? []), entry]);
  const minuteOf = (at: string) => {
    const [hour, minute] = new Date(at).toLocaleTimeString("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).split(":").map(Number);
    return (hour ?? 0) * 60 + (minute ?? 0);
  };
  return (
    <div className="matrix-rabbit-routine">
      <header className="matrix-rabbits-header">
        <button type="button" className="matrix-rabbit-back" onClick={onBack}>Back</button>
        <h1>Daily routine</h1>
        <span className="matrix-rabbits-count" title={`${date} · ${tz}`}>{weekday(date)} · times in your time zone</span>
        <span className="matrix-rabbits-header-spacer" />
        <button type="button" className="matrix-rabbit-back" onClick={() => setDate(shift(date, -1))} aria-label="Previous day">‹</button>
        <button type="button" className="matrix-rabbit-back" onClick={() => setDate(today(tz))}>Today</button>
        <button type="button" className="matrix-rabbit-back" onClick={() => setDate(shift(date, 1))} aria-label="Next day">›</button>
      </header>
      {failed ? <LoadError message="The routine couldn't load." onRetry={() => setAttempt((value) => value + 1)} /> : null}
      {blocks && blocks.length === 0 && frequent.length === 0 ? <p className="matrix-rabbit-empty-line">No routines run on this day.</p> : null}
      {/* R.7: the hour axis sits above the rows, every three hours. */}
      <div className="matrix-rabbit-routine-hours" aria-hidden="true">
        <span />
        <span className="matrix-rabbit-routine-axis">{[6, 9, 12, 15, 18, 21, 0, 3].map((hour) => (
          <span key={hour} style={{ left: `${(dayOffset(hour * 60) / 1440) * 100}%` }}>{String(hour).padStart(2, "0")}:00</span>
        ))}</span>
      </div>
      <ul className="matrix-rabbit-routine-rows">
        {rabbits.filter((rabbit) => byRabbit.has(rabbit.rabbitId) || frequentBy.has(rabbit.rabbitId)).map((rabbit) => (
          <li key={rabbit.rabbitId}>
            <span className="matrix-rabbit-routine-who"><RabbitAvatar look={rabbit.look} size={24} />{rabbit.name}</span>
            <span className="matrix-rabbit-routine-track">
              {/* A routine that runs too often to draw one by one spans the day as one chip (R.7 "every 30 min · check CI"). */}
              {(frequentBy.get(rabbit.rabbitId) ?? []).map((entry) => (
                <span key={entry.routineId} className="matrix-rabbit-routine-block" data-frequent="" data-active={entry.active || undefined}>
                  <span aria-hidden="true">{entry.fires}× today · {entry.name}</span>
                  <span className="matrix-rabbit-sr-only">{entry.name} · runs {entry.fires} times this day{entry.active ? "" : " (paused)"}</span>
                </span>
              ))}
              {(byRabbit.get(rabbit.rabbitId) ?? []).map((block) => (
                <span key={`${block.routineId}:${block.at}`} className="matrix-rabbit-routine-block" data-active={block.active || undefined}
                  style={{ left: `${(dayOffset(minuteOf(block.at)) / 1440) * 100}%` }} title={`${block.name} · ${time(block.at)}${block.active ? "" : " · paused"}`}>
                  <span aria-hidden="true">{time(block.at)} {block.name}</span>
                  <span className="matrix-rabbit-sr-only">{block.name} at {time(block.at)}{block.active ? "" : ", paused"}</span>
                </span>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
