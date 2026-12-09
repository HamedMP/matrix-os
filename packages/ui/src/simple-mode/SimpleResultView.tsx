import { useCallback } from "react";
import { Sparkles } from "lucide-react";
import type { SimpleModeClient, SimpleResult } from "@matrix-os/contracts/simple-mode";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { SimpleLoadError, SimpleStaleNote } from "./SimpleLoadStates.js";
import { useSimpleData } from "./use-simple-data.js";

const STATUS: Record<SimpleResult["status"], { label: string; tone: "done" | "working" | "failed" }> = {
  done: { label: "Done", tone: "done" },
  running: { label: "Running", tone: "working" },
  failed: { label: "Failed", tone: "failed" },
};

function formatValue(value: number, unit: "currency" | "count"): string {
  if (unit === "count") return value.toLocaleString("en-US");
  return value >= 1000 ? `$${Math.round(value / 1000)}k` : `$${value}`;
}

/** Figma 31.4 chart: one series of magnitudes, values labelled under each bar, the best one highlighted. */
function BarChart({ chart }: { chart: NonNullable<SimpleResult["chart"]> }) {
  const max = Math.max(...chart.points.map((p) => p.value), 1);
  const best = chart.points.reduce((top, p) => (p.value > top.value ? p : top), chart.points[0]!);
  const description = chart.points.map((p) => `${p.label} ${formatValue(p.value, chart.unit)}`).join(", ");
  return (
    <div className="sm-chart" role="img" aria-label={`${description}. Best: ${best.label}.`}>
      {chart.points.map((point) => (
        <div key={point.label} className="sm-bar-col">
          <div className="sm-bar-track">
            <div className="sm-bar" data-bar={point.label} {...(point === best ? { "data-best": "true" } : {})} style={{ height: `${(point.value / max) * 100}%` }} />
          </div>
          <span className="sm-bar-label">{point.label}</span>
          <strong className="sm-bar-value">{formatValue(point.value, chart.unit)}</strong>
        </div>
      ))}
    </div>
  );
}

/** Figma 31.4 Simple mode: a result with its summary, chart and sources. */
/** `onShare` is optional: Share shows only when the host can share a result. */
export function SimpleResultView({ client, resultId, onShare, onFollowUp }: { client: SimpleModeClient; resultId: string; onShare?: () => void; onFollowUp: () => void }) {
  const result = useSimpleData(useCallback((signal: AbortSignal) => client.result(resultId, signal), [client, resultId]));
  if (result.kind === "error") return <SimpleLoadError what="This result" offline={result.offline} onRetry={result.reload} />;
  if (result.kind === "loading") return <div className="sm-page" aria-busy="true" />;
  const data = result.data;
  const status = STATUS[data.status];
  return (
    <div className="sm-page">
      <header className="sm-page-head">
        <span className="sm-title-row"><h2>{data.title}</h2><Pill tone={status.tone}>{status.label}</Pill></span>
        <span className="sm-head-actions">
          {onShare ? <Button tone="studio" variant="outline" size="sm" onClick={onShare}>Share</Button> : null}
          <Button tone="studio" size="sm" onClick={onFollowUp}><Sparkles size={12} aria-hidden /> Ask a follow-up</Button>
        </span>
      </header>
      {result.stale ? <SimpleStaleNote onRetry={result.reload} /> : null}
      <p className="sm-summary">{data.summary}</p>
      {data.chart && data.chart.points.length ? <BarChart chart={data.chart} /> : null}
      {data.sources.length ? (
        <section className="sm-sources" aria-label="Sources">
          <strong>Sources</strong>
          <ul>{data.sources.map((s) => <li key={s.name}>{s.detail ? `${s.name} · ${s.detail}` : s.name}</li>)}</ul>
        </section>
      ) : null}
    </div>
  );
}
