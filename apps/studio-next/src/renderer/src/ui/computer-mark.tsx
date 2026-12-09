import type { ComputerIdentity } from "@/platform/computers";

/**
 * Studio/Computer mark (3431:237118): emoji on a tile tinted with the computer's color.
 * sm 16px for tabs, sidebar rows and the status bar; lg 28px for hover card and picker.
 */
export function ComputerMark({ identity, size = "sm", className }: { identity: ComputerIdentity; size?: "sm" | "lg"; className?: string }) {
  const px = size === "sm" ? 16 : 28;
  return (
    <span
      aria-hidden
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden border ${className ?? ""}`}
      style={{
        width: px,
        height: px,
        borderRadius: size === "sm" ? 4 : 7,
        borderColor: `var(--computer-${identity.color})`,
        background: `var(--computer-tint-${identity.color})`,
        fontSize: size === "sm" ? 11 : 17,
        lineHeight: 1,
      }}
    >
      {identity.emoji}
    </span>
  );
}
