import type { CSSProperties } from "react";
import type { RaceMetrics } from "@matrix-os/contracts/agents-orchestration";
import { formatMetric } from "./race-metrics.js";

const muted: CSSProperties = { color: "var(--text-tertiary, var(--muted-foreground))" };
const BEST: CSSProperties = { color: "#15803D", fontWeight: 600 };

const CELLS: ReadonlyArray<{ key: keyof RaceMetrics | "tests" | "diff"; label: string }> = [
  { key: "timeMs", label: "time" }, { key: "costUsd", label: "cost" }, { key: "tokens", label: "tokens" },
  { key: "tests", label: "tests" }, { key: "filesChanged", label: "files" }, { key: "diff", label: "diff" },
];

/** 5.3b per-pane comparison bar: time, cost, tokens, tests, files, diff. `best` names cells highlighted green (RAC-5). */
export function ComparisonBar({ metrics, best = new Set() }: { metrics: RaceMetrics; best?: ReadonlySet<string> }) {
  return <dl className="grid grid-cols-6 gap-1 text-[11px]" data-testid="comparison-bar">
    {CELLS.map((cell) => <div key={cell.key} className="flex flex-col">
      <dt style={muted}>{cell.label}</dt>
      <dd style={best.has(cell.key) ? BEST : undefined}>{formatMetric(cell.key, metrics)}</dd>
    </div>)}
  </dl>;
}
