import engineerSky from "../assets/mascots/engineer-sky.webp";
import opsLeaf from "../assets/mascots/ops-leaf.webp";
import rabbitPaused from "../assets/mascots/rabbit-paused.webp";
import { cx } from "../lib/cx";

/**
 * Mascot/Rabbit 3D (3160:128731): plush rabbit renders, transparent cut-outs scaled down to 160px.
 * Only the variants Studio screens use so far: Engineer · Sky · Headphones (3160:128720),
 * Ops · Leaf · Hard hat (3160:128723) and the Rabbit · Cream · Paused (sleepy, 3160:128717).
 * Use at 40px and up; below that use the flat rabbit glyph.
 */
export const MASCOTS_3D = {
  "engineer-sky": { src: engineerSky, label: "Engineer rabbit" },
  "ops-leaf": { src: opsLeaf, label: "Ops rabbit" },
  "rabbit-paused": { src: rabbitPaused, label: "Sleeping rabbit" },
} as const;

export type Mascot3DName = keyof typeof MASCOTS_3D;

/** Picks a stable mascot for an agent or rabbit name, so the same agent keeps its look. */
export function mascotFor(name: string): Exclude<Mascot3DName, "rabbit-paused"> {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % 2 === 1 ? "engineer-sky" : "ops-leaf";
}

export function Mascot3D({ name, size = 56, decorative = true, className }: { name: Mascot3DName; size?: 40 | 56 | 64 | 80; decorative?: boolean; className?: string }) {
  const mascot = MASCOTS_3D[name];
  return (
    <img
      src={mascot.src}
      alt={decorative ? "" : mascot.label}
      width={size}
      height={size}
      draggable={false}
      className={cx("pointer-events-none shrink-0 select-none object-contain", className)}
    />
  );
}
