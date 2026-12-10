"use client";

import { useCallback, useEffect, useRef } from "react";
import { DEFAULT_VOICE_PREFERENCES, type VoicePreferences } from "@matrix-os/contracts/voice-preferences";
import type { VoicePersonaId } from "@matrix-os/contracts/voice-session";
import type { VoicePreferencesClient } from "../voice-settings/preferences-client.js";
import { useVoicePreferences } from "../voice-settings/use-voice-preferences.js";
import type { TalkDefaults } from "./talk-controller.js";

/** The saved talk settings for the talk layer: defaults for each new session, captions, and the voice pick. */
export function useTalkPreferences(client: VoicePreferencesClient) {
  const { state, edit, useMine: keepMine, retry } = useVoicePreferences(client);
  // A voice pick made in the talk bar is the owner's latest word: on a conflict it wins.
  useEffect(() => { if (state.conflict) keepMine(); }, [state.conflict, keepMine]);
  const preferences: VoicePreferences = state.shown ?? DEFAULT_VOICE_PREFERENCES;
  const latest = useRef(preferences);
  useEffect(() => { latest.current = preferences; }, [preferences]);
  const defaults = useCallback((): TalkDefaults => ({
    turnMode: latest.current.talk.turnMode, persona: latest.current.voice.persona, interruptBySpeaking: latest.current.talk.interruptBySpeaking,
    locale: latest.current.speech.language,
    ...(latest.current.microphone.deviceId ? { deviceId: latest.current.microphone.deviceId } : {}),
  }), []);
  const setPersona = useCallback((persona: VoicePersonaId) => { if (state.shown) edit({ voice: { persona } }); }, [edit, state.shown]);
  const voiceNotice = state.saveFailed ? { message: "Voice not saved · Try again", retry } : null;
  return { preferences, defaults, setPersona, voiceNotice };
}
