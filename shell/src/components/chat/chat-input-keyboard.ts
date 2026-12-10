import type { KeyboardEvent, RefObject } from "react";
import { isMacPlatform } from "@matrix-os/ui/studio";

/** ⌘↵ on macOS, Ctrl+↵ elsewhere, with no other modifier: Figma 5.12's Steer now. */
export function isSteerShortcut(event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">, mac = isMacPlatform()): boolean {
  return event.key === "Enter" && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && !event.altKey && !event.shiftKey;
}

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
  if (event.key === "Escape" && options.query !== null) { options.onDismiss(); return; }
  if (options.onSteer && isSteerShortcut(event) && !event.nativeEvent.isComposing) {
    event.preventDefault(); options.onSteer(); return;
  }
  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
    event.preventDefault(); options.onSubmit();
  }
}
