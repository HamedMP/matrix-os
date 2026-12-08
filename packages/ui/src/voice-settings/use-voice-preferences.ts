"use client";

import { useCallback, useEffect, useReducer, useRef } from "react";
import type { VoicePreferences, VoicePreferencesPatch } from "@matrix-os/contracts/voice-preferences";
import type { VoicePreferencesClient } from "./preferences-client.js";
import { INITIAL_PREFERENCES_STATE, reducePreferences } from "./preferences-model.js";

/**
 * Loads voice preferences and saves edits optimistically, one revision-checked PATCH
 * at a time, in order. A 409 pauses saving until the owner picks a side.
 */
const SAVED_EVENT = "matrix:voice-preferences-saved";

export function useVoicePreferences(client: VoicePreferencesClient) {
  const [state, dispatch] = useReducer(reducePreferences, INITIAL_PREFERENCES_STATE);
  const inFlight = useRef(false);

  // Settings and the talk bar each hold a copy; a save in one reaches the other.
  useEffect(() => {
    const onSaved = (event: Event) => {
      const preferences = (event as CustomEvent<VoicePreferences>).detail;
      if (preferences) dispatch({ type: "external", preferences });
    };
    window.addEventListener(SAVED_EVENT, onSaved);
    return () => window.removeEventListener(SAVED_EVENT, onSaved);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void client.get(controller.signal).then(
      (preferences) => { if (!controller.signal.aborted) dispatch({ type: "loaded", preferences }); },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("[voice-settings] load failed:", error instanceof Error ? error.name : typeof error);
        dispatch({ type: "load_failed" });
      },
    );
    return () => controller.abort();
  }, [client]);

  const next = state.pending[0];
  const revision = state.server?.revision;
  const blocked = state.conflict !== null || state.saveFailed;
  useEffect(() => {
    if (!next || revision === undefined || blocked || inFlight.current) return;
    inFlight.current = true;
    const controller = new AbortController();
    void client.update(next, revision, controller.signal).then((result) => {
      inFlight.current = false;
      if (result.status === "saved") {
        dispatch({ type: "saved", preferences: result.preferences });
        window.dispatchEvent(new CustomEvent(SAVED_EVENT, { detail: result.preferences }));
      }
      else if (result.status === "conflict") dispatch({ type: "conflict", current: result.current });
      else dispatch({ type: "save_failed" });
    }, (error: unknown) => {
      inFlight.current = false;
      console.warn("[voice-settings] save failed:", error instanceof Error ? error.name : typeof error);
      dispatch({ type: "save_failed" });
    });
  }, [blocked, client, next, revision]);

  const edit = useCallback((patch: VoicePreferencesPatch) => dispatch({ type: "edit", patch }), []);
  const useMine = useCallback(() => dispatch({ type: "use_mine" }), []);
  const useTheirs = useCallback(() => dispatch({ type: "use_theirs" }), []);
  const retry = useCallback(() => dispatch({ type: "retry" }), []);
  return { state, edit, useMine, useTheirs, retry };
}
