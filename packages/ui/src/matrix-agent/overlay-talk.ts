/**
 * The overlay's mic button: a click, not a hold, so it always starts hands-free talk (a saved
 * push-to-talk mode would open a session that never captures). Undefined when talk is unavailable.
 */
export function overlayTalkAction(
  talk: { start(mode?: "hands_free" | "push_to_talk"): Promise<void> } | null,
  closeOverlay: () => void,
): (() => void) | undefined {
  if (!talk) return undefined;
  return () => { closeOverlay(); void talk.start("hands_free"); };
}
