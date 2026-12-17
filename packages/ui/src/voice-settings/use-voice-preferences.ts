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

/** A save, announced to the other views of the same account/computer only. */
interface SavedDetail { scope: string | undefined; preferences: VoicePreferences }
function announceSaved(client: VoicePreferencesClient, preferences: VoicePreferences): void {
  window.dispatchEvent(new CustomEvent<SavedDetail>(SAVED_EVENT, { detail: { scope: client.scope, preferences } }));
}

/** Sends edits left over when Settings closed; a conflict or failure is logged (the next open reloads). */
function sendQueued(client: VoicePreferencesClient, patch: VoicePreferencesPatch, revision: number): void {
  void client.update(patch, revision, AbortSignal.timeout(10_000)).then((result) => {
    if (result.status === "saved") announceSaved(client, result.preferences);
    else console.warn("[voice-settings] queued save not applied:", result.status);
  }, (error: unknown) => console.warn("[voice-settings] queued save failed:", error instanceof Error ? error.name : typeof error));
}

/** Later patches win per field; sections merge. */
function mergePatches(patches: readonly VoicePreferencesPatch[]): VoicePreferencesPatch {
  const merged: Record<string, Record<string, unknown>> = {};
  for (const patch of patches) {
    for (const [section, fields] of Object.entries(patch)) merged[section] = { ...merged[section], ...(fields as Record<string, unknown>) };
  }
  return merged as VoicePreferencesPatch;
}

export function useVoicePreferences(client: VoicePreferencesClient) {
  const [state, dispatch] = useReducer(reducePreferences, INITIAL_PREFERENCES_STATE);
  const inFlight = useRef(false);
  /** Edits queued behind a pending save when Settings closed; the save's callback sends them. */
  const queuedOnUnmount = useRef<VoicePreferencesPatch | null>(null);
  const latest = useRef(state);
  useEffect(() => { latest.current = state; }, [state]);
  const clientRef = useRef(client);
  useEffect(() => { clientRef.current = client; }, [client]);

  // Settings and the talk bar each hold a copy; a save in one reaches the other.
  useEffect(() => {
    const onSaved = (event: Event) => {
      const detail = (event as CustomEvent<SavedDetail | undefined>).detail;
      // Another account's or computer's settings never reach this view.
      if (!detail || detail.scope !== clientRef.current.scope) return;
      dispatch({ type: "external", preferences: detail.preferences });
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
      const queued = queuedOnUnmount.current;
      queuedOnUnmount.current = null;
      if (result.status === "saved") {
        dispatch({ type: "saved", preferences: result.preferences });
        announceSaved(client, result.preferences);
        if (queued) sendQueued(client, queued, result.preferences.revision);
      }
      else if (result.status === "conflict") dispatch({ type: "conflict", current: result.current });
      else dispatch({ type: "save_failed" });
    }, (error: unknown) => {
      inFlight.current = false;
      queuedOnUnmount.current = null;
      console.warn("[voice-settings] save failed:", error instanceof Error ? error.name : typeof error);
      dispatch({ type: "save_failed" });
    });
  }, [blocked, client, next, revision]);

  // Leaving Settings mid-save: edits queued behind the pending save are merged and sent once it settles.
  useEffect(() => () => {
    const snapshot = latest.current;
    const queued = snapshot.pending.slice(inFlight.current ? 1 : 0);
    if (queued.length === 0 || snapshot.conflict || snapshot.saveFailed) return;
    const merged = mergePatches(queued);
    if (inFlight.current) queuedOnUnmount.current = merged;
    else if (snapshot.server) sendQueued(clientRef.current, merged, snapshot.server.revision);
  }, []);

  const edit = useCallback((patch: VoicePreferencesPatch) => dispatch({ type: "edit", patch }), []);
  const useMine = useCallback(() => dispatch({ type: "use_mine" }), []);
  const useTheirs = useCallback(() => dispatch({ type: "use_theirs" }), []);
  const retry = useCallback(() => dispatch({ type: "retry" }), []);
  return { state, edit, useMine, useTheirs, retry };
}
