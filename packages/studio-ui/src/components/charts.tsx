import { cx } from "../lib/cx";

/** Round axis steps (1, 2, 2.5, 5 x 10^n) so the top tick sits at or just above the data. */
export function niceTicks(max: number, count = 3): number[] {
  if (!Number.isFinite(max) || max <= 0) return [0];
  const raw = max / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((candidate) => candidate * power >= raw) ?? 10) * power;
  return Array.from({ length: Math.ceil(max / step - 1e-9) + 1 }, (_, index) => Number((index * step).toPrecision(12)));
}

export interface ChartSeries {
  id: string;
  label: string;
  /** A CSS colour from tokens, e.g. `var(--mark-claude)`. */
  color: string;
  values: ReadonlyArray<number | null>;
  /** Soft area under the line (Daily cost, 3g.2). */
  fill?: boolean;
  /** Values from this index on draw dashed (a forecast, 11.3). */
  dashedFrom?: number;
}

const PLOT = { top: 8, right: 0, bottom: 26, left: 50 };

/**
 * Studio/Trend chart (3g.2 Daily cost `3077:27602`, 11.3 Spend to month end `3096:50786`): hairline
 * grid with left value ticks, lines with an optional soft fill or dashed tail, an optional cap line,
 * and up to three date labels underneath. Pure SVG, sized by its container width.
 */
export function TrendChart({ series, xLabels = [], height = 240, formatY = String, cap, ticks: showTicks = true, label, className }: {
  series: readonly ChartSeries[];
  xLabels?: readonly string[];
  height?: number;
  formatY?(value: number): string;
  cap?: { value: number; label: string; color?: string };
  ticks?: boolean;
  label: string;
  className?: string;
}) {
  const points = Math.max(0, ...series.map((line) => line.values.length));
  const peak = Math.max(cap?.value ?? 0, ...series.flatMap((line) => line.values.map((value) => value ?? 0)));
  const ticks = niceTicks(peak);
  const top = ticks[ticks.length - 1] || 1;
  const left = showTicks ? PLOT.left : 0;
  const width = 1000;
  const plotW = width - left - PLOT.right;
  const plotH = height - PLOT.top - PLOT.bottom;
  const x = (index: number) => left + (points <= 1 ? plotW / 2 : (index / (points - 1)) * plotW);
  const y = (value: number) => PLOT.top + plotH - (value / top) * plotH;
  const path = (values: ReadonlyArray<number | null>, from: number, to: number) => {
    let d = "";
    for (let index = from; index <= to && index < values.length; index += 1) {
      const value = values[index];
      if (value == null) continue;
      d += `${d ? "L" : "M"}${x(index).toFixed(1)},${y(value).toFixed(1)}`;
    }
    return d;
  };

  return (
    <div className={cx("relative w-full", className)} style={{ height }}>
      <svg role="img" aria-label={label} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
        {showTicks ? ticks.map((tick) => (
          <line key={tick} x1={left} x2={width} y1={y(tick)} y2={y(tick)} stroke="var(--border-default)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        )) : null}
        {series.map((line) => {
          const solidEnd = line.dashedFrom ?? line.values.length - 1;
          const solid = path(line.values, 0, solidEnd);
          const dashed = line.dashedFrom != null ? path(line.values, line.dashedFrom, line.values.length - 1) : "";
          const lastSolid = Math.min(solidEnd, line.values.length - 1);
          return (
            <g key={line.id}>
              {line.fill && solid ? (
                <path d={`${solid}L${x(lastSolid).toFixed(1)},${y(0).toFixed(1)}L${x(0).toFixed(1)},${y(0).toFixed(1)}Z`} fill={line.color} fillOpacity={0.12} stroke="none" />
              ) : null}
              {solid ? <path d={solid} fill="none" stroke={line.color} strokeWidth={1.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" /> : null}
              {dashed ? <path d={dashed} fill="none" stroke={line.color} strokeOpacity={0.7} strokeWidth={1.5} strokeDasharray="4 4" vectorEffect="non-scaling-stroke" /> : null}
            </g>
          );
        })}
        {cap ? (
          <line x1={left} x2={width} y1={y(cap.value)} y2={y(cap.value)} stroke={cap.color ?? "var(--status-needs-you)"} strokeWidth={1} vectorEffect="non-scaling-stroke" />
        ) : null}
      </svg>
      {showTicks ? ticks.map((tick) => (
        <span key={tick} className="type-caption absolute left-0 -translate-y-1/2 text-text-muted" style={{ top: y(tick) }}>{formatY(tick)}</span>
      )) : null}
      {cap ? (
        <span className="type-caption absolute right-[18px] -translate-y-full pb-0.5" style={{ top: y(cap.value), color: cap.color ?? "var(--status-needs-you)" }}>{cap.label}</span>
      ) : null}
      {xLabels.length ? (
        <div className="type-caption absolute right-0 bottom-0 flex justify-between uppercase text-text-muted" style={{ left: `${(left / width) * 100}%` }}>
          {xLabels.map((text, index) => <span key={`${text}-${index}`}>{text}</span>)}
        </div>
      ) : null}
    </div>
  );
}

export interface BarSegment { id: string; label: string; value: number; display: string; color: string }

/**
 * Studio/Segment bar (3g.2 Cost by type): an 8px bar split by share with 3px gaps, then a wrapping
 * legend of square swatches with label and amount.
 */
export function SegmentBar({ segments, label, className }: { segments: readonly BarSegment[]; label: string; className?: string }) {
  const total = segments.reduce((sum, segment) => sum + Math.max(0, segment.value), 0);
  return (
    <div className={cx("flex flex-col gap-3", className)}>
      <div role="img" aria-label={label} className="flex h-2 w-full gap-[3px]">
        {total > 0 ? segments.filter((segment) => segment.value > 0).map((segment) => (
          <span key={segment.id} className="h-full rounded-full" style={{ flexGrow: segment.value, flexBasis: 0, background: segment.color }} />
        )) : <span className="h-full flex-1 rounded-full bg-sidebar-hover" />}
      </div>
      <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1.5 p-0">
        {segments.map((segment) => (
          <li key={segment.id} className="type-small flex items-center gap-1.5">
            <span aria-hidden className="size-2 rounded-[2px]" style={{ background: segment.color }} />
            <span className="text-text-muted">{segment.label}</span>
            <span className="font-medium text-text-primary">{segment.display}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Studio/Cap bar (11.3 Caps): name and "$1,840 of $2,000" on one line, a 6px track below in the
 * cap's colour. Exposed as a progressbar.
 */
export function CapBar({ name, caption, percent, color, onSelect }: { name: string; caption: string; percent: number; color: string; onSelect?(): void }) {
  const clamped = Math.min(100, Math.max(0, percent));
  const body = (
    <>
      <span className="flex w-full items-baseline gap-2">
        <span className="type-body-medium min-w-0 flex-1 truncate text-left text-text-primary">{name}</span>
        <span className="type-small shrink-0 text-text-muted">{caption}</span>
      </span>
      <span role="progressbar" aria-label={name} aria-valuenow={Math.round(clamped)} aria-valuemin={0} aria-valuemax={100} className="relative h-1.5 w-full overflow-hidden rounded-full bg-sidebar-hover">
        <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${clamped}%`, background: color }} />
      </span>
    </>
  );
  return onSelect ? (
    <button type="button" onClick={onSelect} className="flex w-full flex-col gap-1.5 rounded-sm py-1 hover:opacity-90">{body}</button>
  ) : (
    <div className="flex w-full flex-col gap-1.5 py-1">{body}</div>
  );
}
