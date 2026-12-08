"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { VoiceSurfaceSchema } from "@matrix-os/contracts/voice-session";
import type { z } from "zod/v4";
import { createReplyPlayback, startMicCapture } from "./audio-io.js";
import { createTalkController, VoiceTransportError, type TalkController, type TalkDefaults, type TalkTrack, type VoiceTransport } from "./talk-controller.js";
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

/** Whether this computer offers talk; `update_required` is an older gateway (say "Update your computer to use talk"). */
export type TalkAvailability = "unknown" | "available" | "unavailable" | "update_required";
let availability: TalkAvailability = "unknown";
function setAvailability(next: TalkAvailability) {
  if (availability === next) return;
  availability = next;
  listeners.notify();
}

export function useTalkAvailability(): TalkAvailability {
  return useSyncExternalStore(listeners.add, () => availability, () => "unknown");
}

/** The overlay's note when there is no mic, or undefined (only an older gateway needs saying). */
export function useTalkNotice(): string | undefined {
  return useTalkAvailability() === "update_required" ? "Update your computer to use talk." : undefined;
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
  // The controller keeps the transport it was created with; the capability check uses the same one.
  const [initialTransport] = useState(transport);
  useEffect(() => {
    // The mic, the overlay's mic and the shortcut follow the active controller, which is published
    // only once the computer says talk is available (a managed runtime without a provider says no).
    // A failed check is retried once; until it succeeds there is no mic (fail closed).
    const abort = new AbortController();
    let retry: ReturnType<typeof setTimeout> | null = null;
    const check = (attempt: number) => {
      Promise.resolve().then(() => initialTransport.capabilities(AbortSignal.any([abort.signal, AbortSignal.timeout(CAPABILITIES_TIMEOUT_MS)]))).then(
        (capabilities) => {
          if (abort.signal.aborted) return;
          const offered = capabilities?.talk?.status === "available";
          setAvailability(offered ? "available" : "unavailable");
          if (offered) setActive(controller);
        },
        (error: unknown) => {
          if (abort.signal.aborted) return;
          if (error instanceof VoiceTransportError && error.code === "update_required") { setAvailability("update_required"); return; }
          console.warn("[voice] capabilities unavailable:", error instanceof Error ? error.name : typeof error);
          if (attempt === 0) retry = setTimeout(() => check(1), CAPABILITIES_RETRY_MS);
        },
      );
    };
    check(0);
    return () => {
      abort.abort();
      if (retry) clearTimeout(retry);
      if (active === controller) setActive(null);
      setAvailability("unknown");
      void controller.stop().finally(() => controller.dispose());
    };
  }, [controller, initialTransport]);
  return controller;
}

const CAPABILITIES_TIMEOUT_MS = 10_000;
const CAPABILITIES_RETRY_MS = 30_000;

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
export function useTalkShortcut(
  controller: TalkController | null,
  enabled = true,
  subscribeToKeys?: (listener: (phase: "down" | "up", source: object) => void) => () => void,
): () => void {
  useEffect(() => {
    if (!enabled || !controller) return;
    let heldBy: object | null = null;
    const onPhase = (phase: "down" | "up", source: object) => {
      if (phase === "down" && !heldBy) {
        heldBy = source;
        void controller.press();
      } else if (phase === "up" && heldBy === source) {
        heldBy = null;
        controller.release();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isTalkKey(event)) return;
      event.preventDefault();
      if (!event.repeat) onPhase("down", window);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (heldBy === window && isTalkRelease(event)) onPhase("up", window);
    };
    const onBlur = () => { if (heldBy) onPhase("up", heldBy); };
    const unsubscribe = subscribeToKeys?.(onPhase);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      unsubscribe?.();
      onBlur();
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [controller, enabled, subscribeToKeys]);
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
