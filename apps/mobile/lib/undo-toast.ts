import { AccessibilityInfo } from "react-native";

import type { showToast } from "@/lib/toast";

const UNDO_MS = 6_000;
// Someone who listens to the screen has to find the button first.
const UNDO_SCREEN_READER_MS = 30_000;

/** Says what was done, with a button that takes it back. `show` decides whether there is still someone to tell. */
export async function showUndoToast(
  show: (...toast: Parameters<typeof showToast>) => void,
  message: string,
  undo: () => void,
): Promise<void> {
  const listening = await AccessibilityInfo.isScreenReaderEnabled();
  show(message, "success", {
    durationMs: listening ? UNDO_SCREEN_READER_MS : UNDO_MS,
    action: { label: "Undo", onPress: undo },
  });
}
