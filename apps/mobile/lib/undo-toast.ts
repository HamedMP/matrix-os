import { AccessibilityInfo } from "react-native";

import { showToast } from "@/lib/toast";

const UNDO_MS = 6_000;
// Someone who listens to the screen has to find the button first.
const UNDO_SCREEN_READER_MS = 30_000;

/** Says what was done, with a button that takes it back. */
export async function showUndoToast(message: string, undo: () => void): Promise<void> {
  const listening = await AccessibilityInfo.isScreenReaderEnabled();
  showToast(message, "success", {
    durationMs: listening ? UNDO_SCREEN_READER_MS : UNDO_MS,
    action: { label: "Undo", onPress: undo },
  });
}
