import type { TalkState } from "@matrix-os/ui/voice";

/**
 * Electron's announced talk shortcut. Main reports the key-down (`phase: "down"`) and, for
 * hold actions, the release (`phase: "up"`, also sent when the window loses focus mid-hold).
 * - down: a second press while a push-to-talk turn is held ends it (fallback if a release was
 *   lost); anything else presses, which also retries a failed or ended session.
 * - up: ends a held turn; with no hold in progress it is ignored.
 */
export function announcedTalkAction(
  state: Pick<TalkState, "open" | "phase" | "turnMode">,
  holdingTurn: boolean,
  phase: "down" | "up" = "down",
): "press" | "release" | "ignore" {
  if (phase === "up") return holdingTurn ? "release" : "ignore";
  const live = state.open && state.phase !== "error" && state.phase !== "ended";
  return live && state.turnMode === "push_to_talk" && holdingTurn ? "release" : "press";
}
