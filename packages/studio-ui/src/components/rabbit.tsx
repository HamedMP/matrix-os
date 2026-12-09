import cocoa from "../assets/mascots/heads/cocoa.webp";
import coral from "../assets/mascots/heads/coral.webp";
import cream from "../assets/mascots/heads/cream.webp";
import dustyPink from "../assets/mascots/heads/dusty-pink.webp";
import gold from "../assets/mascots/heads/gold.webp";
import leaf from "../assets/mascots/heads/leaf.webp";
import lilac from "../assets/mascots/heads/lilac.webp";
import mint from "../assets/mascots/heads/mint.webp";
import navy from "../assets/mascots/heads/navy.webp";
import plum from "../assets/mascots/heads/plum.webp";
import sage from "../assets/mascots/heads/sage.webp";
import sky from "../assets/mascots/heads/sky.webp";
import tangerine from "../assets/mascots/heads/tangerine.webp";
import teal from "../assets/mascots/heads/teal.webp";
import terracotta from "../assets/mascots/heads/terracotta.webp";
import { cx } from "../lib/cx";

/**
 * Mascot/Rabbit avatar (3179:121547, heads from 76-H `3177:121347`): one plush head per fur colour,
 * the same set `@matrix-os/brand` ships. 96px sources, drawn at 20-56px.
 */
export const RABBIT_HEADS = {
  cream, sky, gold, coral, leaf, lilac, tangerine, teal, plum, sage,
  dusty_pink: dustyPink, navy, mint, terracotta, cocoa,
} as const;

export type RabbitFur = keyof typeof RABBIT_HEADS;

export function isRabbitFur(value: string): value is RabbitFur {
  return Object.hasOwn(RABBIT_HEADS, value);
}

/** Meter fill: calm green while the rabbit has what it needs, orange once it is running low. */
export function needTone(percent: number): "ok" | "low" {
  return percent < 50 ? "low" : "ok";
}

/**
 * Need meter (R.1 "Need / Needs" `3154:115669`, R.10): 12 medium label, muted percent, 8px sunken
 * track with a done-green fill that turns needs-you orange under half. Exposed as a meter.
 */
export function NeedMeter({ label, percent, width = 230, className }: { label: string; percent: number; width?: number; className?: string }) {
  const clamped = Math.min(100, Math.max(0, Math.round(percent)));
  return (
    <span className={cx("flex w-full flex-col gap-1", className)}>
      <span className="flex items-center gap-2">
        <span className="type-small-medium text-text-primary">{label}</span>
        <span className="min-w-0 flex-1" />
        <span className="type-caption text-text-muted">{clamped}%</span>
      </span>
      <span
        role="meter"
        aria-label={label}
        aria-valuenow={clamped}
        aria-valuemin={0}
        aria-valuemax={100}
        className="relative h-2 overflow-hidden rounded-full bg-surface-sunken"
        style={{ width }}
      >
        <span className={cx("absolute inset-y-0 left-0 rounded-[4px]", needTone(clamped) === "low" ? "bg-status-needs-you" : "bg-status-done")} style={{ width: `${clamped}%` }} />
      </span>
    </span>
  );
}

/** A rabbit's head in its fur colour. Unknown colours fall back to cream (the rabbit's own). */
export function RabbitAvatar({ fur, size = 26, label, dimmed = false, className }: {
  fur: string;
  size?: 20 | 26 | 40 | 56;
  /** Accessible name; omit when the row already names the rabbit. */
  label?: string;
  /** Paused and offline rabbits read quieter. */
  dimmed?: boolean;
  className?: string;
}) {
  const src = isRabbitFur(fur) ? RABBIT_HEADS[fur] : RABBIT_HEADS.cream;
  return (
    <img
      src={src}
      alt={label ?? ""}
      width={size}
      height={size}
      draggable={false}
      className={cx("pointer-events-none shrink-0 select-none object-contain", dimmed && "opacity-60 grayscale-[40%]", className)}
    />
  );
}
