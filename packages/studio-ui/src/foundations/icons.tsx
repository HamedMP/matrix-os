import type { LucideIcon, LucideProps } from "lucide-react";
import type { ComponentType, CSSProperties, SVGProps } from "react";

/**
 * Iconography (Foundations): Lucide outline only, 1.33px stroke at every size.
 * Sizes: 16 nav/rail, 14 rows/tabs/buttons, 12 chips and the status bar.
 * Colour: text-muted by default, text-primary when active, status colour only for status.
 * Kinds: terminal = Terminal, chat = MessageSquare, file = File, bot = Bot, computer = Monitor/Laptop/Server.
 */
export const STROKE = 1.33;

export type GlyphProps = { size?: number; strokeWidth?: number; absoluteStrokeWidth?: boolean; className?: string };
/** A lucide icon or a custom glyph drawn on the same grid. */
export type Glyph = LucideIcon | ComponentType<GlyphProps>;

// className/style are named here because LucideProps' element attributes do not resolve under every tsconfig.
export function Icon({ icon: Glyph, size = 14, ...rest }: { icon: LucideIcon; size?: number; className?: string; style?: CSSProperties } & Omit<LucideProps, "ref">) {
  return <Glyph size={size} strokeWidth={STROKE} absoluteStrokeWidth aria-hidden {...rest} />;
}

/** Renders any glyph (lucide or custom) at a Figma box size with the Studio stroke. */
export function GlyphIcon({ glyph: G, size = 14, className }: { glyph: Glyph; size?: number; className?: string }) {
  return <G size={size} strokeWidth={STROKE} absoluteStrokeWidth className={className} aria-hidden />;
}

type CustomGlyphProps = GlyphProps & Omit<SVGProps<SVGSVGElement>, "strokeWidth">;

/** icon/swarm (3179:175807): Agents. Three nodes joined by links, on the 16px grid. */
export function SwarmIcon({ size = 16, strokeWidth: _s, absoluteStrokeWidth: _a, ...rest }: CustomGlyphProps) {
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

/** Rabbits rail glyph (Figma rail:Rabbits): two ears and a round face. */
export function RabbitsIcon({ size = 16, strokeWidth: _s, absoluteStrokeWidth: _a, ...rest }: CustomGlyphProps) {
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
