import { useEffect, useRef, useState } from "react";
import { Gauge } from "lucide-react";
import {
  UsageStatusSummarySchema,
  usageStatusIsStale,
  type UsageStatusSummary,
} from "@matrix-os/contracts/ai-usage";
import { StatusItem } from "../studio/primitives/StatusItem.js";
import { registerStatusSegment } from "../studio/registry/registries.js";
import { agentName } from "./format.js";

/**
 * The status-bar spend segment (spec 2792 LC-17, Figma 11.2 3077:27160):
 * today's spend, hidden until something was recorded, marked stale after 10
 * minutes. Its popover compares today with 30 days and links to AI usage.
 */
export const USAGE_SEGMENT_POLL_MS = 60_000;
const usd = new Intl.NumberFormat("en", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const micro = (value: number | null) => (value === null ? "Unpriced" : usd.format(value / 1_000_000));

export type UsageSummaryLoader = (signal: AbortSignal) => Promise<unknown>;

export function useUsageStatus(load: UsageSummaryLoader, pollMs = USAGE_SEGMENT_POLL_MS): UsageStatusSummary | null {
  const [summary, setSummary] = useState<UsageStatusSummary | null>(null);
  useEffect(() => {
    let controller = new AbortController();
    const read = () => {
      controller.abort();
      controller = new AbortController();
      const { signal } = controller;
      load(AbortSignal.any([signal, AbortSignal.timeout(10_000)]))
        .then((value) => {
          const parsed = UsageStatusSummarySchema.safeParse(value);
          if (!signal.aborted && parsed.success) setSummary(parsed.data);
        })
        .catch((error: unknown) => {
          // Keep the last value; it turns stale on its own after 10 minutes.
          if (!signal.aborted) console.warn("[ai-usage] status summary unavailable", error instanceof Error ? error.name : typeof error);
        });
    };
    read();
    const timer = setInterval(read, pollMs);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [load, pollMs]);
  return summary;
}

function Sparkline({ points }: { points: readonly number[] }) {
  const max = Math.max(...points, 0);
  if (points.length < 2 || max === 0) return null;
  const path = points.map((value, index) => `${(index / (points.length - 1)) * 100},${30 - (value / max) * 28}`).join(" ");
  return (
    <svg className="mx-usage-spark" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={path} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function UsagePopover({ summary, onOpenUsage }: { summary: UsageStatusSummary; onOpenUsage?: () => void }) {
  return (
    <div className="mx-usage-popover" role="dialog" aria-label="AI spend today">
      <div className="mx-usage-popover__row"><span>Today</span><strong>{micro(summary.todayMicroUsd)}</strong></div>
      <div className="mx-usage-popover__row"><span>Last 30 days</span><strong>{micro(summary.last30MicroUsd)}</strong></div>
      <Sparkline points={summary.sparkline} />
      {summary.byHarness.length > 0 ? (
        <ul className="mx-usage-popover__list">
          {summary.byHarness.map((row) => <li key={row.harness}><span>{agentName(row.harness)}</span><span>{micro(row.todayMicroUsd)}</span></li>)}
        </ul>
      ) : null}
      {onOpenUsage ? <button type="button" className="mx-usage-popover__open" onClick={onOpenUsage}>Open AI usage</button> : null}
    </div>
  );
}

export function StatusUsageSegment({ load, onOpenUsage, now = () => new Date() }: {
  load: UsageSummaryLoader;
  onOpenUsage?: () => void;
  now?: () => Date;
}) {
  const summary = useUsageStatus(load);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  if (!summary || summary.empty) return null;
  const stale = usageStatusIsStale(summary, now());
  return (
    <div className="mx-usage-segment" ref={root} data-stale={stale ? "true" : undefined}>
      <StatusItem
        icon={Gauge}
        tone={stale ? "warn" : "default"}
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        label={`AI spend today ${micro(summary.todayMicroUsd)}${stale ? ", may be out of date" : ""}`}
      >
        {micro(summary.todayMicroUsd)} today{stale ? " · stale" : ""}
      </StatusItem>
      {open ? <UsagePopover summary={summary} onOpenUsage={onOpenUsage ? () => { setOpen(false); onOpenUsage(); } : undefined} /> : null}
    </div>
  );
}

/** Registers the segment on the right of the Studio status bar, behind the lifecycle flag. */
export function registerUsageStatusSegment(load: UsageSummaryLoader, onOpenUsage?: () => void): () => void {
  return registerStatusSegment({
    id: "ws15-usage-today",
    side: "right",
    order: 40,
    flag: "studio_v2_lifecycle",
    component: function UsageToday() { return <StatusUsageSegment load={load} onOpenUsage={onOpenUsage} />; },
  });
}
