import type { LucideIcon, LucideProps } from "lucide-react";
import type React from "react";
import type { SVGProps } from "react";

/**
 * Icons. Figma's Studio icons are lucide at a fixed 1.33px stroke, so we use
 * lucide-react with an absolute stroke width. Pass the Figma box size (12/14/16/18).
 * Custom glyphs that lucide lacks (swarm, rabbits) live below.
 */
export const STROKE = 1.33;

export function Icon({ icon: Glyph, size = 14, ...rest }: { icon: LucideIcon; size?: number } & Omit<LucideProps, "ref">) {
  return <Glyph size={size} strokeWidth={STROKE} absoluteStrokeWidth aria-hidden {...rest} />;
}

type GlyphProps = { size?: number; strokeWidth?: number; absoluteStrokeWidth?: boolean } & Omit<SVGProps<SVGSVGElement>, "strokeWidth">;

/** Renders any feature glyph (lucide or custom) at a Figma box size with the Studio stroke. */
export function GlyphIcon({ glyph: G, size = 14, className }: { glyph: LucideIcon | React.ComponentType<GlyphProps>; size?: number; className?: string }) {
  return <G size={size} strokeWidth={STROKE} absoluteStrokeWidth className={className} aria-hidden />;
}

/** icon/swarm: Agents. Three nodes joined by links (Figma 3179:175807). Drawn on a 16px grid. */
export function SwarmIcon({ size = 16, strokeWidth: _s, absoluteStrokeWidth: _a, ...rest }: GlyphProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden {...rest}>
      <g stroke="currentColor" strokeWidth={STROKE} strokeLinecap="round">
        <path d="M6.78 5.8 4.72 9.7M9.22 5.8l2.06 3.9M6.1 12h3.8" />
      </g>
      <g fill="currentColor">
        <circle cx="8" cy="3.5" r="1.75" />
        <circle cx="3.5" cy="12" r="1.75" />
        <circle cx="12.5" cy="12" r="1.75" />
      </g>
    </svg>
  );
}

/** Rabbits rail glyph (Figma rail:Rabbits frame): two ears and a round face. */
export function RabbitsIcon({ size = 16, strokeWidth: _s, absoluteStrokeWidth: _a, ...rest }: GlyphProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden {...rest}>
      <g stroke="currentColor" strokeWidth={STROKE} strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 7V3a1 1 0 0 1 2 0v3.33" />
        <path d="M8 6.33v-4a1 1 0 0 1 2 0V7" />
        <path d="M12.33 10.33C12.33 12.36 10.39 14 8 14s-4.33-1.64-4.33-3.67S5.6 6.67 8 6.67s4.33 1.64 4.33 3.66Z" />
        <path d="M6.33 10h.01M9.67 10h.01" />
      </g>
    </svg>
  );
}
