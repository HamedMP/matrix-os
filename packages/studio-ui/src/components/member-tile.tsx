import { cx } from "../lib/cx";

export const AVATAR_COLORS = ["violet", "cyan", "amber", "rose", "slate"] as const;
export type AvatarColor = (typeof AVATAR_COLORS)[number];

const FILL: Record<AvatarColor, string> = {
  violet: "bg-avatar-violet",
  cyan: "bg-avatar-cyan",
  amber: "bg-avatar-amber",
  rose: "bg-avatar-rose",
  slate: "bg-avatar-slate",
};

/** A stable avatar colour for a person id (same person, same colour on every screen). */
export function avatarColorFor(id: string): AvatarColor {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length]!;
}

const SIZE = {
  24: { box: "size-6", text: "type-caption-medium", ai: "rounded-[7px]" },
  32: { box: "size-8", text: "type-body-strong", ai: "rounded-[9px]" },
  40: { box: "size-10", text: "type-heading", ai: "rounded-[11px]" },
} as const;

/**
 * Team member tile (15.1 Team 3081:30152 person, 3081:30210 AI employee): initial on a filled tile.
 * People are circles in an avatar colour; AI employees are rounded squares in the brand accent.
 */
export function MemberTile({ name, kind, color, size = 40, className }: {
  name: string;
  kind: "person" | "ai";
  color?: AvatarColor;
  size?: 24 | 32 | 40;
  className?: string;
}) {
  const geometry = SIZE[size];
  const initial = name.trim().slice(0, 1).toUpperCase() || "?";
  return (
    <span
      role="img"
      aria-label={kind === "ai" ? `${name}, AI employee` : name}
      className={cx(
        "inline-flex shrink-0 items-center justify-center text-brand-on-accent",
        geometry.box,
        geometry.text,
        kind === "ai" ? cx("bg-brand-accent", geometry.ai) : cx("rounded-full", FILL[color ?? avatarColorFor(name)]),
        className,
      )}
    >
      {initial}
    </span>
  );
}
