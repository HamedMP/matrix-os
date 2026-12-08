"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { VoiceSurfaceSchema } from "@matrix-os/contracts/voice-session";
import type { z } from "zod/v4";
import { createReplyPlayback, startMicCapture } from "./audio-io.js";
import { createTalkController, type TalkController, type TalkDefaults, type TalkTrack, type VoiceTransport } from "./talk-controller.js";
import { setTalkLevels } from "./talk-levels.js";
import { talkStore } from "./talk-store.js";
import { createListenerSet } from "../matrix-agent/listeners.js";

let active: TalkController | null = null;
const listeners = createListenerSet();
function setActive(next: TalkController | null) {
  if (active === next) return;
  active = next;
  listeners.notify();
}

/** The active controller outside React (Studio ⌘K commands). */
export function getActiveTalkController(): TalkController | null {
  return active;
}

/** The renderer's one talk controller, for the titlebar mic and the overlay's mic. */
export function useActiveTalkController(): TalkController | null {
  return useSyncExternalStore(listeners.add, () => active, () => null);
}

const browserAudio = {
  startMic: startMicCapture,
  createPlayback: createReplyPlayback,
};

/**
 * Creates the renderer's talk controller on the real microphone and speakers and
 * publishes it; ends talk and releases every device on unmount.
 */
export function useTalkHost({ transport, surface, defaults, track }: { transport: VoiceTransport; surface: z.infer<typeof VoiceSurfaceSchema> | (() => z.infer<typeof VoiceSurfaceSchema>); defaults?: () => TalkDefaults; track?: TalkTrack }): TalkController {
  const [controller] = useState(() => createTalkController({ transport, audio: browserAudio, store: talkStore, surface, onLevels: setTalkLevels, ...(defaults ? { defaults } : {}), ...(track ? { track } : {}) }));
  useEffect(() => {
    setActive(controller);
    return () => {
      setActive(null);
      void controller.stop().finally(() => controller.dispose());
    };
  }, [controller]);
  return controller;
}

function isTalkKey(event: KeyboardEvent): boolean {
  return event.code === "Space" && event.shiftKey && (event.metaKey || event.ctrlKey) && !event.altKey;
}

/** Releasing Space or any of its modifiers ends a push-to-talk hold. */
function isTalkRelease(event: KeyboardEvent): boolean {
  return event.code === "Space" || event.key === "Meta" || event.key === "Control" || event.key === "Shift";
}

// swarm-stub: `voice.talk` with keyUp from the shortcut contract (#4083). On Electron the
// main process announces key-down (call `press`); key-up still reaches the page.
/**
 * ⌘⇧Space (Ctrl+Shift+Space elsewhere): hands-free taps start and end talk; with
 * push-to-talk, hold to talk and release to send (TK-1). Returns `press` for hosts
 * whose key-down arrives another way.
 */
export function useTalkShortcut(controller: TalkController | null, enabled = true): () => void {
  useEffect(() => {
    if (!enabled || !controller) return;
    let down = false;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isTalkKey(event)) return;
      event.preventDefault();
      if (event.repeat || down) return;
      down = true;
      void controller.press();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (!down || !isTalkRelease(event)) return;
      down = false;
      controller.release();
    };
    const onBlur = () => { if (down) { down = false; controller.release(); } };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [controller, enabled]);
  return useCallback(() => {
    if (!controller) return;
    void controller.press();
    // The page sees the release; a one-shot listener ends the hold.
    const onKeyUp = (event: KeyboardEvent) => {
      if (!isTalkRelease(event)) return;
      window.removeEventListener("keyup", onKeyUp, true);
      controller.release();
    };
    window.addEventListener("keyup", onKeyUp, true);
  }, [controller]);
}
