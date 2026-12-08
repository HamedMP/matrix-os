"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import type { VoiceSurfaceSchema } from "@matrix-os/contracts/voice-session";
import type { z } from "zod/v4";
import { createReplyPlayback, startMicCapture } from "./audio-io.js";
import { createTalkController, type TalkController, type TalkDefaults, type VoiceTransport } from "./talk-controller.js";
import { setTalkLevels } from "./talk-levels.js";
import { talkStore } from "./talk-store.js";

let active: TalkController | null = null;
const listeners = new Set<() => void>();
function setActive(next: TalkController | null) {
  if (active === next) return;
  active = next;
  for (const listener of [...listeners]) listener();
}

/** The active controller outside React (Studio ⌘K commands). */
export function getActiveTalkController(): TalkController | null {
  return active;
}

/** The renderer's one talk controller, for the titlebar mic and the overlay's mic. */
export function useActiveTalkController(): TalkController | null {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => active, () => null);
}

const browserAudio = {
  startMic: startMicCapture,
  createPlayback: createReplyPlayback,
};

/**
 * Creates the renderer's talk controller on the real microphone and speakers and
 * publishes it; ends talk and releases every device on unmount.
 */
export function useTalkHost({ transport, surface, defaults }: { transport: VoiceTransport; surface: z.infer<typeof VoiceSurfaceSchema>; defaults?: () => TalkDefaults }): TalkController {
  const [controller] = useState(() => createTalkController({ transport, audio: browserAudio, store: talkStore, surface, onLevels: setTalkLevels, ...(defaults ? { defaults } : {}) }));
  useEffect(() => {
    setActive(controller);
    return () => {
      setActive(null);
      void controller.stop();
    };
  }, [controller]);
  return controller;
}

function isTalkKey(event: KeyboardEvent): boolean {
  return event.code === "Space" && event.shiftKey && (event.metaKey || event.ctrlKey) && !event.altKey;
}

// swarm-stub: `voice.talk` from the shortcut contract (#4083). On Electron the main
// process announces it; on Web this listener is the binding. Hold-to-talk comes with B3.
/** ⌘⇧Space (Ctrl+Shift+Space elsewhere) taps hands-free talk on and off. */
export function useTalkShortcut(controller: TalkController | null, enabled = true): void {
  useEffect(() => {
    if (!enabled || !controller) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || !isTalkKey(event)) return;
      event.preventDefault();
      void (controller.isActive() ? controller.stop() : controller.start());
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [controller, enabled]);
}
