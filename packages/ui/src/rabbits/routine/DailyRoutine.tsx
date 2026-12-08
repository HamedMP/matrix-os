import { useEffect, useState } from "react";
import type { RabbitRoutineBlock, RabbitRoutineSummary, RabbitSummary } from "@matrix-os/contracts/rabbits";
import { RabbitAvatar } from "../RabbitAvatar.js";
import { LoadError } from "../LoadError.js";
import { RabbitsClientError, type RabbitsClient } from "../rabbits-client.js";

function today(tz: string): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date())
    .map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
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
  const minuteOf = (at: string) => {
    const [hour, minute] = new Date(at).toLocaleTimeString("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).split(":").map(Number);
    return (hour ?? 0) * 60 + (minute ?? 0);
  };
  return (
    <div className="matrix-rabbit-routine">
      <header className="matrix-rabbits-header">
        <button type="button" className="matrix-rabbit-back" onClick={onBack}>Back</button>
        <h1>Daily routine</h1>
        <span className="matrix-rabbits-count">{date} · {tz}</span>
        <span className="matrix-rabbits-header-spacer" />
        <button type="button" className="matrix-rabbit-back" onClick={() => setDate(shift(date, -1))} aria-label="Previous day">‹</button>
        <button type="button" className="matrix-rabbit-back" onClick={() => setDate(today(tz))}>Today</button>
        <button type="button" className="matrix-rabbit-back" onClick={() => setDate(shift(date, 1))} aria-label="Next day">›</button>
      </header>
      {failed ? <LoadError message="The routine couldn't load." onRetry={() => setAttempt((value) => value + 1)} /> : null}
      {blocks && blocks.length === 0 && frequent.length === 0 ? <p className="matrix-rabbit-empty-line">No routines run on this day.</p> : null}
      {frequent.length > 0 ? (
        <ul className="matrix-rabbit-routine-frequent" aria-label="Frequent routines">
          {frequent.map((entry) => (
            <li key={entry.routineId}>
              {rabbits.find((rabbit) => rabbit.rabbitId === entry.rabbitId)?.name ?? "A rabbit"} · {entry.name} · runs {entry.fires} times this day{entry.active ? "" : " (paused)"}
            </li>
          ))}
        </ul>
      ) : null}
      <ul className="matrix-rabbit-routine-rows">
        {rabbits.filter((rabbit) => byRabbit.has(rabbit.rabbitId)).map((rabbit) => (
          <li key={rabbit.rabbitId}>
            <span className="matrix-rabbit-routine-who"><RabbitAvatar look={rabbit.look} size={20} />{rabbit.name}</span>
            <span className="matrix-rabbit-routine-track">
              {(byRabbit.get(rabbit.rabbitId) ?? []).map((block) => (
                <span key={`${block.routineId}:${block.at}`} className="matrix-rabbit-routine-block" data-active={block.active || undefined}
                  style={{ left: `${(minuteOf(block.at) / 1440) * 100}%` }} title={`${block.name} · ${time(block.at)}${block.active ? "" : " · paused"}`}>
                  <span className="matrix-rabbit-sr-only">{block.name} at {time(block.at)}{block.active ? "" : ", paused"}</span>
                </span>
              ))}
            </span>
          </li>
        ))}
      </ul>
      <div className="matrix-rabbit-routine-hours" aria-hidden="true">{[0, 6, 12, 18, 24].map((hour) => <span key={hour}>{String(hour).padStart(2, "0")}:00</span>)}</div>
    </div>
  );
}
