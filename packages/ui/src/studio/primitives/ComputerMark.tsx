import { Box, Brain, Building2, Cloud, Cpu, Flame, Globe, HardDrive, House, Laptop, Monitor, Package, Rabbit, Server, Terminal, Zap, type LucideIcon } from "lucide-react";
import type { ComputerIcon, ComputerIdentity } from "../computers/computer-identity.js";
import "./computer-mark.css";

const ICONS: Record<ComputerIcon, LucideIcon> = {
  cloud: Cloud, laptop: Laptop, server: Server, monitor: Monitor, cpu: Cpu, "hard-drive": HardDrive, box: Box, globe: Globe,
  rabbit: Rabbit, brain: Brain, zap: Zap, flame: Flame, house: House, "building-2": Building2, package: Package, terminal: Terminal,
};

/** The glyph inside a mark or a picker cell: the chosen Lucide icon, else the emoji. */
export function ComputerGlyph({ identity, size }: { identity: Pick<ComputerIdentity, "emoji" | "icon">; size: "sm" | "lg" }) {
  if (!identity.icon) return <>{identity.emoji}</>;
  const Icon = ICONS[identity.icon];
  return <Icon aria-hidden width={size === "sm" ? 10 : 16} height={size === "sm" ? 10 : 16} strokeWidth={size === "sm" ? 2 : 1.75} />;
}

/**
 * Figma Studio/Computer mark `3431:237118`: the computer's emoji (or icon) on its tint tile with a border in its accent.
 * `label` is the computer's name (and state), so the mark is never the only cue. Without a label the mark is
 * decorative (its row already names the computer).
 */
export function ComputerMark({ identity, label, size = "sm" }: { identity: ComputerIdentity; label?: string; size?: "sm" | "lg" }) {
  const style = identity.icon ? "icon" : "emoji";
  return label ? (
    <span className="st-computer-mark" data-color={identity.color} data-size={size} data-style={style} role="img" aria-label={label} title={label}>
      <ComputerGlyph identity={identity} size={size} />
    </span>
  ) : (
    <span className="st-computer-mark" data-color={identity.color} data-size={size} data-style={style} aria-hidden="true">
      <ComputerGlyph identity={identity} size={size} />
    </span>
  );
}
