"use client";

import { AlertTriangle } from "lucide-react";
import type { VoicePreferencesClient } from "./preferences-client.js";
import { useVoicePreferences } from "./use-voice-preferences.js";
import { DictationSection, PrivacySection, SpeechModelSection, TalkModeSection, VoicePersonaSection } from "./sections.js";
import { MicrophoneSection } from "./MicrophoneSection.js";

export interface VoiceSettingsSectionProps {
  client: VoicePreferencesClient;
  platform: "mac" | "other";
  /** Electron with on-device speech can keep audio local; Web says why it cannot. */
  surface: "web" | "electron";
  /** From voice capabilities: the active adapter can change speaking speed. */
  supportsSpeed?: boolean;
}

/** Settings · Voice (Figma 24.5, 3127:74000), common options first. */
export function VoiceSettingsSection({ client, platform, surface, supportsSpeed = false }: VoiceSettingsSectionProps) {
  const { state, edit, useMine, useTheirs, retry } = useVoicePreferences(client);
  if (state.status === "loading" && !state.shown) return <p role="status" className="voice-settings-note">Loading voice settings…</p>;
  if (!state.shown) return <div role="alert" className="voice-settings-note">Voice settings are unavailable right now. Check your connection and try again.</div>;
  const preferences = state.shown;
  // Parity exception (spec surface matrix): browsers have no supported local speech runtime.
  const onDeviceReason = surface === "web" ? "On-device speech needs the Matrix desktop app." : "On-device models are not available in this version yet.";
  const common = { preferences, edit, platform };
  return <div className="voice-settings">
    {state.conflict ? <div role="alert" className="voice-settings-banner">
      <AlertTriangle size={14} aria-hidden="true" /><span>Changed on another device.</span>
      <button type="button" onClick={useMine}>Use mine</button><button type="button" onClick={useTheirs}>Use theirs</button>
    </div> : null}
    {state.saveFailed ? <div role="alert" className="voice-settings-banner">
      <AlertTriangle size={14} aria-hidden="true" /><span>Couldn't save. Your change is still here.</span>
      <button type="button" onClick={retry}>Try again</button>
    </div> : null}
    <TalkModeSection {...common} />
    <VoicePersonaSection {...common} supportsSpeed={supportsSpeed} />
    <DictationSection {...common} onDevice={false} />
    <SpeechModelSection {...common} onDeviceReason={onDeviceReason} />
    <MicrophoneSection preferences={preferences} edit={edit} />
    <PrivacySection {...common} keepLocalReason={onDeviceReason} />
  </div>;
}
