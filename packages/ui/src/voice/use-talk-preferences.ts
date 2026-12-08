"use client";

import { useCallback, useEffect, useRef } from "react";
import { DEFAULT_VOICE_PREFERENCES, type VoicePreferences } from "@matrix-os/contracts/voice-preferences";
import type { VoicePersonaId } from "@matrix-os/contracts/voice-session";
import type { VoicePreferencesClient } from "../voice-settings/preferences-client.js";
import { useVoicePreferences } from "../voice-settings/use-voice-preferences.js";
import type { TalkDefaults } from "./talk-controller.js";

/** The saved talk settings for the talk layer: defaults for each new session, captions, and the voice pick. */
export function useTalkPreferences(client: VoicePreferencesClient) {
  const { state, edit } = useVoicePreferences(client);
  const preferences: VoicePreferences = state.shown ?? DEFAULT_VOICE_PREFERENCES;
  const latest = useRef(preferences);
  useEffect(() => { latest.current = preferences; }, [preferences]);
  const defaults = useCallback((): TalkDefaults => ({
    turnMode: latest.current.talk.turnMode, persona: latest.current.voice.persona, interruptBySpeaking: latest.current.talk.interruptBySpeaking,
  }), []);
  const setPersona = useCallback((persona: VoicePersonaId) => { if (state.shown) edit({ voice: { persona } }); }, [edit, state.shown]);
  return { preferences, defaults, setPersona };
}
