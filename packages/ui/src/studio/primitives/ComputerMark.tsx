import type { ComputerIdentity } from "../computers/computer-identity.js";

/**
 * Figma Studio/Computer mark `3431:237118`: the computer's emoji on its tint tile with a border in its accent.
 * `label` is the computer's name (and state), so the mark is never the only cue.
 */
export function ComputerMark({ identity, label, size = "sm" }: { identity: ComputerIdentity; label: string; size?: "sm" | "lg" }) {
  return (
    <span className="st-computer-mark" data-color={identity.color} data-size={size} role="img" aria-label={label} title={label}>
      {identity.emoji}
    </span>
  );
}
