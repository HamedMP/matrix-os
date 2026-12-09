import type { RaceEntry, RaceMetrics } from "@matrix-os/contracts/agents-orchestration";

/** RAC-3: an unknown value is "—", never 0. */
export function formatMetric(metric: keyof RaceMetrics | "tests" | "diff", metrics: RaceMetrics): string {
  switch (metric) {
    case "timeMs": return metrics.timeMs === null ? "—" : metrics.timeMs < 60_000 ? `${Math.round(metrics.timeMs / 1000)}s` : `${Math.floor(metrics.timeMs / 60_000)}m ${Math.round((metrics.timeMs % 60_000) / 1000)}s`;
    case "costUsd": return metrics.costUsd === null ? "—" : `$${metrics.costUsd.toFixed(2)}`;
    case "tokens": return metrics.tokens === null ? "—" : metrics.tokens >= 1_000 ? `${(metrics.tokens / 1_000).toFixed(1)}k` : String(metrics.tokens);
    case "tests": return metrics.testsTotal === null || metrics.testsPassed === null ? "—" : `${metrics.testsPassed}/${metrics.testsTotal}`;
    case "filesChanged": return metrics.filesChanged === null ? "—" : String(metrics.filesChanged);
    case "diff": return metrics.additions === null || metrics.deletions === null ? "—" : `+${metrics.additions} −${metrics.deletions}`;
    default: return "—";
  }
}


/** An entry can win once it ran (RAC-6); its tests decide whether the person must confirm "No tests ran". */
export function pickable(entry: RaceEntry): boolean {
  return entry.state === "done" || entry.state === "running";
}
