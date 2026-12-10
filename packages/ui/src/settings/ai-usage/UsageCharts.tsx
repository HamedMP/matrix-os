import { useState } from "react";
import type { FleetUsage, UsageAgent } from "@matrix-os/contracts/ai-usage";
import { money, number } from "../../ai-usage/format.js";
import { HarnessIcon } from "../../agents-providers/AgentRow.js";
import { SettingsSegmented } from "../SettingsSegmented.js";

export type UsageView = "cost" | "tokens";

const W = 400;
const H = 180;
const dayLabel = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

function dayText(day: string): string {
  const parsed = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(parsed) ? dayLabel.format(new Date(parsed)).toUpperCase() : day;
}

/** A "nice" ceiling for the value axis: 1, 2 or 5 times a power of ten. */
function niceCeiling(max: number): number {
  if (!(max > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(max));
  for (const step of [1, 2, 5, 10]) if (step * power >= max) return step * power;
  return 10 * power;
}

function axisValue(view: UsageView, value: number): string {
  if (value === 0) return "0";
  return view === "cost" ? `$${number(value)}` : number(value);
}

/**
 * Figma 3g.2 daily chart: one area series with a value axis (three gridlines) and first / middle / last dates.
 * The report has one total per day, so there is one series (Figma's per-harness lines need per-day harness totals).
 */
export function DailyUsageChart({ usage, view }: { usage: FleetUsage; view: UsageView }) {
  const days = usage.summary.daily;
  const values = days.map((day) => (view === "cost" ? day.estimatedUsd ?? 0 : day.tokens));
  const top = niceCeiling(Math.max(...values, 0));
  const x = (index: number) => (days.length <= 1 ? W / 2 : (index / (days.length - 1)) * W);
  const y = (value: number) => H - (value / top) * H;
  const points = values.map((value, index) => `${x(index).toFixed(1)},${y(value).toFixed(1)}`);
  const line = points.length > 0 ? `M${points.join(" L")}` : "";
  const area = points.length > 0 ? `${line} L${x(values.length - 1).toFixed(1)},${H} L${x(0).toFixed(1)},${H} Z` : "";
  const ticks = [top, top / 2, 0];
  const dateIndexes = days.length > 2 ? [0, Math.floor((days.length - 1) / 2), days.length - 1] : days.map((_, index) => index);
  const title = view === "cost" ? "Daily cost" : "Daily tokens";
  return (
    <figure className="mx-usage-daily mx-usage-chart" aria-label={title}>
      <figcaption>{title}</figcaption>
      <div className="mx-usage-chart__plot">
        <div className="mx-usage-chart__axis" aria-hidden="true">
          {ticks.map((tick) => <span key={tick} className="mx-usage-chart__y">{axisValue(view, tick)}</span>)}
        </div>
        <div className="mx-usage-chart__canvas">
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${title}, ${days.length} days`}>
            {ticks.map((tick) => <line key={tick} className="mx-usage-chart__grid" x1="0" x2={W} y1={y(tick)} y2={y(tick)} vectorEffect="non-scaling-stroke" />)}
            {area ? <path className="mx-usage-chart__area" d={area} /> : null}
            {line ? <path className="mx-usage-chart__line" d={line} vectorEffect="non-scaling-stroke" /> : null}
          </svg>
          <div className="mx-usage-chart__dates" aria-hidden="true">
            {dateIndexes.map((index) => <span key={index} className="mx-usage-chart__x">{dayText(days[index]!.day)}</span>)}
          </div>
        </div>
      </div>
    </figure>
  );
}

type Breakdown = "model" | "day";
const BREAKDOWNS: ReadonlyArray<{ id: Breakdown; label: string }> = [{ id: "model", label: "Model" }, { id: "day", label: "Day" }];

/** Figma 3g.2 breakdown: ranked rows with a share bar, by model or by day. */
export function UsageBreakdown({ usage, view }: { usage: FleetUsage; view: UsageView }) {
  const [by, setBy] = useState<Breakdown>("model");
  const measure = (row: { estimatedUsd: number | null; tokens: number }) => (view === "cost" ? row.estimatedUsd ?? 0 : row.tokens);
  const rows = by === "model"
    ? usage.summary.models.slice(0, 20).map((row) => ({ key: `${row.agent}:${row.model}`, label: row.model, agent: row.agent as UsageAgent | null, value: measure(row), cost: row.estimatedUsd, tokens: row.tokens }))
    : [...usage.summary.daily].filter((day) => day.requests > 0).reverse().slice(0, 31)
      .map((day) => ({ key: day.day, label: dayText(day.day), agent: null, value: measure(day), cost: day.estimatedUsd, tokens: day.tokens }));
  const total = rows.reduce((sum, row) => sum + row.value, 0);
  if (usage.summary.models.length === 0) return null;
  return (
    <section className="mx-usage-breakdown">
      <header className="mx-usage-breakdown__head">
        <h3 className="mx-settings-card__title">Breakdown</h3>
        <SettingsSegmented<Breakdown> label="Breakdown by" value={by} options={BREAKDOWNS} onChange={setBy} />
      </header>
      <table className="mx-usage-models" aria-label="Breakdown">
        <thead>
          <tr>
            <th scope="col" className="mx-usage-breakdown__rank">#</th>
            <th scope="col">{by === "model" ? "Model" : "Day"}</th>
            <th scope="col" className="mx-usage-breakdown__num">Cost</th>
            <th scope="col" className="mx-usage-breakdown__num">Share</th>
            <th scope="col" className="mx-usage-breakdown__num">Tokens</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => {
            const part = total > 0 ? row.value / total : 0;
            return (
              <tr key={row.key}>
                <td className="mx-usage-breakdown__rank">{index + 1}</td>
                <td>
                  <span className="mx-usage-breakdown__name">
                    {row.agent ? <HarnessIcon harness={row.agent} /> : null}
                    {row.label}
                  </span>
                  <span className="mx-usage-breakdown__bar" data-agent={row.agent ?? undefined} style={{ width: `${Math.max(2, part * 100)}%` }} aria-hidden="true" />
                </td>
                <td className="mx-usage-breakdown__num">{money(row.cost)}</td>
                <td className="mx-usage-breakdown__num">{(Math.round(part * 1000) / 10).toFixed(1)}%</td>
                <td className="mx-usage-breakdown__num">{number(row.tokens)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
