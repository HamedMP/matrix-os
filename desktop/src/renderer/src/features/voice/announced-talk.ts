import type { TalkState } from "@matrix-os/ui/voice";

/**
 * Electron's announced talk shortcut (main sends only the key-down): in push-to-talk the
 * next press ends a held turn; anything else, including a failed or ended session, presses.
 */
export function announcedTalkAction(state: Pick<TalkState, "open" | "phase" | "turnMode">, holdingTurn: boolean): "press" | "release" {
  const live = state.open && state.phase !== "error" && state.phase !== "ended";
  return live && state.turnMode === "push_to_talk" && holdingTurn ? "release" : "press";
}
