import type { RaceMetrics } from "@matrix-os/contracts/agents-orchestration";
import { formatMetric } from "./race-metrics.js";
import "./agents-page.css";

const CELLS: ReadonlyArray<{ key: keyof RaceMetrics | "tests" | "diff"; label: string }> = [
  { key: "timeMs", label: "Time" }, { key: "costUsd", label: "Cost" }, { key: "tokens", label: "Tokens" },
  { key: "tests", label: "Tests" }, { key: "filesChanged", label: "Files" }, { key: "diff", label: "Diff" },
];

/** 5.3b pane footer (`3120:68367`): time, cost, tokens, tests, files, diff; `best` cells are tinted green (RAC-5). */
export function ComparisonBar({ metrics, best = new Set() }: { metrics: RaceMetrics; best?: ReadonlySet<string> }) {
  return <dl className="agents-race-bar" data-testid="comparison-bar">
    {CELLS.map((cell) => <div key={cell.key} className="agents-race-cell" data-best={best.has(cell.key) ? "true" : undefined}>
      <dt>{cell.label}</dt>
      <dd style={best.has(cell.key) ? { fontWeight: 600 } : undefined}>{formatMetric(cell.key, metrics)}</dd>
    </div>)}
  </dl>;
}
