import type { CanonicalChatRun } from "@matrix-os/contracts";

type Measurement = number | null | undefined;

export interface SessionUsage {
  elapsedMs?: Measurement;
  startedAt?: Measurement;
  inputTokens?: Measurement;
  outputTokens?: Measurement;
  cachedInputTokens?: Measurement;
  totalTokens?: Measurement;
}

export function compact(value: Measurement) {
  return value == null ? "—" : value >= 1_000 ? `${(value / 1_000).toFixed(1)}k` : String(value);
}

export function formatElapsed(ms: Measurement) {
  if (ms == null) return "—";
  if (ms > 0 && ms < 1_000) return "<1s";
  const seconds = Math.floor(ms / 1_000);
  if (seconds >= 3_600) return `${Math.floor(seconds / 3_600)}h ${Math.floor(seconds / 60) % 60}m`;
  if (seconds >= 60) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${seconds}s`;
}

type SettledUsage = Omit<SessionUsage, "startedAt">;

/** Each field is known only when every run in the measurement window reported it. */
export function usageFromRuns(runs: readonly SettledUsage[]): SettledUsage {
  function sum(field: keyof SettledUsage) {
    if (!runs.length) return undefined;
    let total = 0;
    for (const run of runs) {
      const value = run[field];
      if (value == null || !Number.isFinite(value) || value < 0) return undefined;
      total += value;
    }
    return total;
  }
  return {
    elapsedMs: sum("elapsedMs"),
    inputTokens: sum("inputTokens"),
    outputTokens: sum("outputTokens"),
    cachedInputTokens: sum("cachedInputTokens"),
    totalTokens: sum("totalTokens"),
  };
}

/** Join only measurements attributed to this run. Account/project usage aggregates have no chat identity. */
export function chatRunUsage(
  runs: readonly CanonicalChatRun[],
  observations?: Readonly<Record<string, SettledUsage>>,
): SessionUsage {
  const settled = runs.filter(run => run.completedAt);
  const running = runs.find(run => run.startedAt && !run.completedAt && !["completed", "failed", "aborted"].includes(run.status));
  const usage = usageFromRuns(settled.map(run => ({
    ...observations?.[run.id],
    elapsedMs: run.startedAt ? Date.parse(run.completedAt!) - Date.parse(run.startedAt) : undefined,
  })));
  return { ...usage, startedAt: running?.startedAt ? Date.parse(running.startedAt) : undefined };
}
