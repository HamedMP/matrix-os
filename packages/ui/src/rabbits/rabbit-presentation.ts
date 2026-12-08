import type { MascotFlatState } from "@matrix-os/brand";
import { mascotBadge, mascotAccent } from "@matrix-os/brand";
import { rabbitAvatarDot, type RabbitState } from "@matrix-os/contracts/rabbits";

export function flatStateFor(state: RabbitState): MascotFlatState {
  const dot = rabbitAvatarDot(state);
  return dot === "none" ? "idle" : dot;
}

/** Pill and dot colours come from the brand status tokens (FR-33). Idle and paused stay neutral. */
export function rabbitStatusTone(state: RabbitState): string | null {
  const dot = rabbitAvatarDot(state);
  if (dot === "working") return mascotBadge.working;
  if (dot === "needs_you") return mascotBadge.needs_you;
  if (dot === "offline") return mascotAccent.offlineFur;
  return null;
}

/** Avatar status for a derived state; "done" is a transient UI overlay (FR-17). */
export function avatarStatusFor(state: RabbitState): "none" | "working" | "needs_you" | "offline" {
  return rabbitAvatarDot(state);
}
