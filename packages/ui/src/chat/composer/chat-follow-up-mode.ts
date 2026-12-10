import { useState } from "react";
import { isMacPlatform } from "../../studio/primitives/primitive-model.js";
import type { ChatFollowUpMode } from "./ChatSteerQueueSwitch.js";

/** Figma 5.12: while a run is active, a Studio composer queues what it sends (Web and Electron Desktop). */
export const CHAT_QUEUE_PLACEHOLDER = "Queue a follow-up…";

/** The Send button's label while it steers the active run (Figma 5.12 Steer now picked). */
export const CHAT_STEER_SEND_LABEL = "Steer the run";

/** ⌘↵ on macOS, Ctrl+↵ elsewhere, with no other modifier: Figma 5.12's Steer now. */
export function isSteerShortcut(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  mac = isMacPlatform(),
): boolean {
  return event.key === "Enter" && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && !event.altKey && !event.shiftKey;
}

/**
 * The Steer/Queue choice a Studio composer owns while a run is active (Figma 5.12). ↵ always queues and ⌘↵ always
 * steers; the choice decides what the Send button does. Steering needs a run that takes same-run steering, so
 * `sendSteers` is false whenever `steerAvailable` is. A waiting tool approval takes ⌘↵ before the composer sees it
 * (the approval dock listens in the capture phase), and with no active run ⌘↵ keeps the host's existing behaviour.
 */
export function useChatFollowUpMode({ running, steerAvailable }: { running: boolean; steerAvailable: boolean }) {
  const [mode, setMode] = useState<ChatFollowUpMode>("queue");
  return { mode, setMode, sendSteers: running && steerAvailable && mode === "steer" };
}
