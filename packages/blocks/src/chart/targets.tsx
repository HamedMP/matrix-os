/** chart.ring, chart.bullet, chart.funnel and chart.number. Every figure, target and maximum comes from data. */
import { useEffect, useRef } from "react";
import { chartBulletManifest, chartFunnelManifest, chartNumberManifest, chartRingManifest } from "../manifests/measures.js";
import { defineBlock } from "../manifest.js";
import { formatValue, rowKey, rowsOf } from "../format.js";
import { figure, label, surface } from "../styles.js";
import { useBlockTheme } from "../theme.js";
import { colorAt, num, text } from "../values.js";

const MAX_RINGS = 4;
const CIRCUMFERENCE = 2 * Math.PI * 40;

function share(value: number, max: number): number {
  return Math.round(Math.min(Math.max(value / max, 0), 1) * 100);
}

export const chartRing = defineBlock({
  manifest: chartRingManifest,
  Component: ({ props, data }) => {
    const theme = useBlockTheme();
    const rings = rowsOf(data.rows, 50)
      .map((row) => ({ row, value: num(row[props.value]), max: num(row[props.max]) }))
      .filter((ring): ring is { row: Record<string, unknown>; value: number; max: number } => ring.value !== null && ring.max !== null && ring.max > 0)
      .slice(0, MAX_RINGS);
    return (
      <figure style={{ ...surface, margin: 0, display: "grid", gap: "var(--space)" }}>
        {props.title ? <figcaption style={label}>{props.title}</figcaption> : null}
        <div style={{ display: "flex", flexWrap: "wrap", gap: "calc(var(--space) * 2)" }}>
          {rings.map((ring, index) => {
            const name = text(ring.row[props.label], 40);
            const percent = share(ring.value, ring.max);
            const center = props.format ? formatValue(ring.value, props.format, theme) : `${percent}%`;
            return (
              <div key={rowKey(ring.row, index)} style={{ display: "grid", justifyItems: "center", gap: 6 }}>
                <svg role="img" aria-label={`${name || "Goal"}: ${percent}%`} viewBox="0 0 100 100" width={88} height={88}>
                  <circle cx={50} cy={50} r={40} fill="none" stroke="var(--s3)" strokeWidth={8} />
                  <circle cx={50} cy={50} r={40} fill="none" stroke={colorAt(index)} strokeWidth={8} strokeLinecap="round" strokeDasharray={`${(percent / 100) * CIRCUMFERENCE} ${CIRCUMFERENCE}`} transform="rotate(-90 50 50)" />
                  <text x={50} y={50} textAnchor="middle" dominantBaseline="central" fill="var(--tx)" fontSize={18}>{center}</text>
                </svg>
                <span style={{ ...label, fontSize: 12 }}>{name}</span>
              </div>
            );
          })}
        </div>
      </figure>
    );
  },
});

export const chartBullet = defineBlock({
  manifest: chartBulletManifest,
  Component: ({ props, data }) => {
    const theme = useBlockTheme();
    const rows = rowsOf(data.rows, 20)
      .map((row) => ({ row, value: num(row[props.value]), target: num(row[props.target]) }))
      .filter((bar): bar is { row: Record<string, unknown>; value: number; target: number } => bar.value !== null && bar.target !== null && bar.value >= 0 && bar.target > 0);
    return (
      <ol aria-label={props.title || "Against target"} style={{ ...surface, listStyle: "none", margin: 0, display: "grid", gap: "calc(var(--space) * 2)" }}>
        {rows.map((bar, index) => {
          const scale = Math.max(bar.value, bar.target) * 1.1;
          const missed = props.goal === "under" ? bar.value > bar.target : bar.value < bar.target;
          const color = props.goal === "under" ? (missed ? "var(--er)" : colorAt(index)) : missed ? colorAt(index) : "var(--ok)";
          return (
            <li key={rowKey(bar.row, index)} style={{ display: "grid", gap: 6 }}>
              <span style={{ display: "flex", justifyContent: "space-between", gap: "var(--space)", fontSize: 14 }}>
                <span>{text(bar.row[props.label], 40)}</span>
                <span style={{ ...label, fontSize: 12, fontVariantNumeric: "tabular-nums" }}>{`${formatValue(bar.value, props.format, theme)} of ${formatValue(bar.target, props.format, theme)}`}</span>
              </span>
              <span aria-hidden style={{ position: "relative", display: "block", height: 8, borderRadius: 4, background: "var(--s3)" }}>
                <span style={{ display: "block", height: 8, borderRadius: 4, width: `${(bar.value / scale) * 100}%`, background: color }} />
                <span data-target style={{ position: "absolute", top: -4, bottom: -4, width: 2, left: `${(bar.target / scale) * 100}%`, background: "var(--tx)" }} />
              </span>
            </li>
          );
        })}
      </ol>
    );
  },
});

export const chartFunnel = defineBlock({
  manifest: chartFunnelManifest,
  Component: ({ props, data }) => {
    const theme = useBlockTheme();
    const stages = rowsOf(data.rows, 12)
      .map((row) => ({ row, value: num(row[props.value]) }))
      .filter((stage): stage is { row: Record<string, unknown>; value: number } => stage.value !== null && stage.value >= 0);
    const top = Math.max(...stages.map((stage) => stage.value), 1);
    return (
      <ol aria-label={props.title || "Funnel"} style={{ ...surface, listStyle: "none", margin: 0, display: "grid", gap: "var(--space)" }}>
        {stages.map((stage, index) => (
          <li key={rowKey(stage.row, index)} style={{ display: "grid", gridTemplateColumns: "minmax(0, 2fr) minmax(0, 3fr) auto", alignItems: "center", gap: "calc(var(--space) * 1.5)", minHeight: 32 }}>
            <span style={{ fontSize: 14 }}>{text(stage.row[props.label], 40)}</span>
            <span aria-hidden style={{ display: "block", height: 20, borderRadius: "var(--r1)", width: `${Math.max((stage.value / top) * 100, 2)}%`, background: "var(--c2)", opacity: 1 - index * 0.15 }} />
            <span style={{ ...label, fontSize: 12, fontVariantNumeric: "tabular-nums", textAlign: "end" }}>{formatValue(stage.value, props.format, theme)}</span>
          </li>
        ))}
      </ol>
    );
  },
});

const COUNT_MS = 600;

function prefersStillness(): boolean {
  return typeof window === "undefined" || typeof window.matchMedia !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export const chartNumber = defineBlock({
  manifest: chartNumberManifest,
  Component: ({ props, data }) => {
    const theme = useBlockTheme();
    const value = num(data.value) ?? 0;
    const final = formatValue(value, props.format, theme);
    const shown = useRef<HTMLSpanElement>(null);
    const previous = useRef(0);
    const { locale, timeZone } = theme;
    useEffect(() => {
      const element = shown.current;
      const from = previous.current;
      previous.current = value;
      if (!element) return undefined;
      if (prefersStillness() || from === value) {
        element.textContent = final;
        return undefined;
      }
      const started = performance.now();
      let frame = 0;
      const step = (now: number) => {
        const progress = Math.min((now - started) / COUNT_MS, 1);
        const eased = 1 - (1 - progress) ** 3;
        element.textContent = progress < 1 ? formatValue(from + (value - from) * eased, props.format, { locale, timeZone }) : final;
        if (progress < 1) frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
      return () => {
        cancelAnimationFrame(frame);
        element.textContent = final;
      };
    }, [value, final, props.format, locale, timeZone]);
    return (
      <div role="group" aria-label={`${props.label || "Figure"}: ${final}`} style={{ ...surface, display: "grid", gap: "var(--space)" }}>
        {props.label ? <p aria-hidden style={label}>{props.label}</p> : null}
        <span ref={shown} aria-hidden style={{ ...figure, fontSize: 48, fontVariantNumeric: "tabular-nums" }} />
        {props.caption ? <p style={label}>{props.caption}</p> : null}
      </div>
    );
  },
});
