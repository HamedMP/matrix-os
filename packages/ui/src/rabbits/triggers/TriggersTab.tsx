import { useEffect, useState } from "react";
import type { RabbitRoutineBlock, RabbitRoutineSummary, RabbitRun } from "@matrix-os/contracts/rabbits";
import { RabbitsClientError, type RabbitsClient } from "../rabbits-client.js";
import { LoadError } from "../LoadError.js";
import { today } from "../routine/DailyRoutine.js";
import { TriggersView, type RabbitTriggerRow, type RabbitTriggerRun } from "./TriggersView.js";

interface TriggerData { blocks: RabbitRoutineBlock[]; frequent: RabbitRoutineSummary[]; runs: RabbitRun[] }

/** One Schedule row per routine of this rabbit: the next firing today, "Paused", or a count for frequent routines. */
function scheduleRows(rabbitId: string, data: TriggerData, now: number, time: (at: string) => string): RabbitTriggerRow[] {
  const rows = new Map<string, RabbitTriggerRow>();
  for (const block of data.blocks) {
    if (block.rabbitId !== rabbitId || rows.has(block.routineId)) continue;
    const next = data.blocks.find((entry) => entry.routineId === block.routineId && entry.rabbitId === rabbitId && Date.parse(entry.at) > now);
    const detail = !block.active ? "Paused" : next ? `Next today at ${time(next.at)}` : "No more runs today";
    rows.set(block.routineId, { id: block.routineId, kind: "schedule", title: `Schedule · ${block.name}`, detail, enabled: block.active });
  }
  for (const entry of data.frequent) {
    if (entry.rabbitId !== rabbitId || rows.has(entry.routineId)) continue;
    rows.set(entry.routineId, { id: entry.routineId, kind: "schedule", title: `Schedule · ${entry.name}`,
      detail: entry.active ? `Runs ${entry.fires} times today` : "Paused", enabled: entry.active });
  }
  return [...rows.values()];
}

/** Finished schedule runs only: a run still going is neither OK nor Failed yet. */
function scheduleRuns(runs: readonly RabbitRun[], time: (at: string) => string): RabbitTriggerRun[] {
  return runs.filter((run) => run.trigger === "schedule" && (run.status === "completed" || run.status === "failed"))
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt)).map((run) => ({
    id: run.taskId, at: time(run.startedAt), title: "Schedule",
    detail: run.status === "completed" ? "Finished" : "Did not finish", ok: run.status === "completed",
  }));
}

/**
 * 34.6 Triggers on the rabbit profile, from real data: today's routines and the run history. Switches are read-only
 * and Test is hidden until the gateway has pause and test endpoints for routines; app-event triggers come later.
 */
export function TriggersTab({ client, rabbitId, name, timeZone }: { client: RabbitsClient; rabbitId: string; name: string; timeZone?: string }) {
  const tz = timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [data, setData] = useState<TriggerData | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    Promise.all([client.routineDay(today(tz), tz), client.activity(rabbitId, undefined, controller.signal)]).then(
      ([day, activity]) => { if (!controller.signal.aborted) setData({ blocks: day.blocks, frequent: day.frequent, runs: activity.runs }); },
      (error: unknown) => {
        console.warn("[rabbits] triggers unavailable", error instanceof RabbitsClientError ? error.code : "UnknownError");
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [client, rabbitId, tz, attempt]);
  if (failed) return <LoadError message="Couldn't load this rabbit's triggers." onRetry={() => setAttempt((value) => value + 1)} />;
  if (!data) return <p className="matrix-rabbit-caption" role="status">Loading triggers…</p>;
  const time = (at: string) => new Date(at).toLocaleTimeString(undefined, { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const now = Date.now();
  // The soonest active firing still ahead today; later days are not loaded here.
  const next = data.blocks.filter((block) => block.rabbitId === rabbitId && block.active && Date.parse(block.at) > now)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
  return <TriggersView name={name} triggers={scheduleRows(rabbitId, data, now, time)} runs={scheduleRuns(data.runs, time)}
    {...(next ? { nextRun: `today ${time(next.at)}` } : {})} />;
}
