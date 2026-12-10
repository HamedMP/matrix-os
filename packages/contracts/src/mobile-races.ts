import { z } from "zod/v4";

/**
 * M4.7 Race result · pick a winner (`3220:192029`) and M4.8 Race · no finished
 * run yet (`3220:192159`) on phones, shared by Native and Web Mobile. Diffs,
 * hunk merge and "Save as a benchmark" stay on the desktop: WS-4 serves no
 * phone operation for them yet.
 *
 * swarm-stub: mirrors WS-4's `RaceSchema` and `PickRaceRequestSchema`
 * (`agents.races.{get,pick}`, draft #4264), read leniently. Replace with the producer's when it lands (D23).
 */
const Count = z.number().int().min(0).nullable();
export const MobileRaceEntrySchema = z.object({
  id: z.string().min(1).max(64),
  harness: z.string().max(32),
  model: z.string().max(64).nullable(),
  state: z.enum(["pending", "running", "done", "failed"]),
  metrics: z.object({
    timeMs: Count,
    costUsd: z.number().min(0).nullable(),
    testsPassed: Count,
    testsTotal: Count,
    additions: Count,
    deletions: Count,
  }),
});
export type MobileRaceEntry = z.infer<typeof MobileRaceEntrySchema>;

export const MobileRaceSchema = z.object({
  id: z.string().min(1).max(64),
  task: z.string().max(8_000),
  state: z.enum(["running", "finished", "picked", "cancelled"]),
  winnerEntryId: z.string().max(64).nullable(),
  revision: z.number().int().min(1),
  entries: z.array(MobileRaceEntrySchema).max(4),
});
export type MobileRace = z.infer<typeof MobileRaceSchema>;
export const MobileRaceResponseSchema = z.object({ race: MobileRaceSchema });

const HARNESS: Record<string, string> = { claude: "Claude", codex: "Codex", opencode: "OpenCode", pi: "Pi", hermes: "Hermes", openclaw: "OpenClaw" };

function testsRan(entry: MobileRaceEntry): boolean {
  return entry.metrics.testsTotal !== null && entry.metrics.testsTotal > 0 && entry.metrics.testsPassed !== null;
}

/** A finished run whose tests all passed: the only kind the phone lets win (a run with no tests never does). */
function canWin(entry: MobileRaceEntry): boolean {
  return entry.state === "done" && testsRan(entry) && entry.metrics.testsPassed === entry.metrics.testsTotal;
}

function tag(entry: MobileRaceEntry): string {
  if (entry.state === "running" || entry.state === "pending") return "Running";
  if (canWin(entry)) return "Tests pass";
  if (entry.state === "done" && testsRan(entry)) return `${entry.metrics.testsTotal! - entry.metrics.testsPassed!} failing`;
  return "Can't win";
}

function minutes(ms: number | null): string | null {
  return ms === null ? null : `${Math.max(1, Math.round(ms / 60_000))}m`;
}

function rank(entry: MobileRaceEntry): number[] {
  const ratio = testsRan(entry) ? entry.metrics.testsPassed! / entry.metrics.testsTotal! : -1;
  const size = (entry.metrics.additions ?? 0) + (entry.metrics.deletions ?? 0);
  const finished = entry.state === "done" ? 0 : entry.state === "failed" ? 2 : 1;
  return [finished, -ratio, size];
}

function compare(a: number[], b: number[]): number {
  for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return a[index]! - b[index]!;
  return 0;
}

/** The Pick a winner screen: who finished, ranked by tests then diff size, and which runs may win. */
export function pickWinnerView(race: MobileRace) {
  const labels = new Map(race.entries.map((entry, index) => [entry.id, `Run ${String.fromCharCode(65 + index)}`]));
  const label = (entry: MobileRaceEntry) => [labels.get(entry.id), HARNESS[entry.harness] ?? entry.harness, entry.model].filter(Boolean).join(" · ");
  // A run that failed or timed out is over but never finished: it is not counted.
  const finished = race.entries.filter((entry) => entry.state === "done").length;
  const open = race.state === "running" || race.state === "finished";
  const rows = [...race.entries].sort((a, b) => compare(rank(a), rank(b))).map((entry) => {
    const { metrics } = entry;
    const tests = testsRan(entry) ? `${metrics.testsPassed} / ${metrics.testsTotal} tests` : entry.state === "done" || entry.state === "failed" ? "No tests ran" : "Running tests";
    const diff = metrics.additions !== null || metrics.deletions !== null ? `+${metrics.additions ?? 0} −${metrics.deletions ?? 0}` : null;
    return {
      id: entry.id,
      label: label(entry),
      tag: tag(entry),
      detail: [tests, diff].filter(Boolean).join(" · "),
      meta: [minutes(metrics.timeMs), metrics.costUsd === null ? null : `$${metrics.costUsd.toFixed(2)}`].filter(Boolean).join(" · ") || "—",
      pickable: open && canWin(entry),
      pickLabel: `Pick ${labels.get(entry.id)}`,
    };
  });
  const winner = race.entries.find((entry) => entry.id === race.winnerEntryId);
  return {
    title: "Pick a winner",
    subtitle: `${race.task.split("\n")[0]!.slice(0, 80)} · ${race.entries.length} runs`,
    summary: finished === 0
      ? `0 of ${race.entries.length} finished · waiting for the first test run.`
      : `${finished} of ${race.entries.length} runs finished. Ranked by tests, then diff size.`,
    rows,
    waiting: open && !rows.some((row) => row.pickable) ? "Pick a winner · waiting for a finished run" : null,
    winner: winner ? `${label(winner)} won` : null,
  };
}

/** `agents.races.pick`: keep this run's branch, against the race as shown. */
export function pickRequestFor(race: MobileRace, entryId: string) {
  return { raceId: race.id, pick: { entryId, baseRevision: race.revision, confirmNoTests: false } };
}
