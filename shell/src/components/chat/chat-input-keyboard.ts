import type { KeyboardEvent, RefObject } from "react";
import { isSteerShortcut } from "@matrix-os/ui";

/**
 * `onSteer` is set only while a run is active: ⌘↵ then belongs to Steer now and never sends a new turn. A waiting
 * approval takes ⌘↵ first (its dock listens in the capture phase), so this handler never sees that key.
 */
export function handleChatInputKey(event: KeyboardEvent<HTMLTextAreaElement>, options: {
  query: string | null; mentionListRef: RefObject<HTMLDivElement | null>; onDismiss(): void; onSubmit(): void; onSteer?: () => void;
}) {
  if (event.key === "ArrowDown" && options.query !== null) {
    const first = options.mentionListRef.current?.querySelector<HTMLButtonElement>('button[role="option"]:not(:disabled)');
    if (first) { event.preventDefault(); first.focus(); return; }
  }
  // Handled: closing the @ picker must not also stop the run (Studio's Esc).
  if (event.key === "Escape" && options.query !== null) { event.preventDefault(); options.onDismiss(); return; }
  if (options.onSteer && isSteerShortcut(event) && !event.nativeEvent.isComposing) {
    event.preventDefault(); options.onSteer(); return;
  }
  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
    event.preventDefault(); options.onSubmit();
  }
}
