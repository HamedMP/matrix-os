"use client";

import { VOICE_PERSONAS, type VoicePersonaId } from "@matrix-os/contracts/voice-session";
import type { VoicePreferences, VoicePreferencesPatch } from "@matrix-os/contracts/voice-preferences";
import { Choice, Row, Section, Segmented, Switch } from "./controls.js";

export interface SectionProps {
  preferences: VoicePreferences;
  edit: (patch: VoicePreferencesPatch) => void;
  platform: "mac" | "other";
}

const SPEEDS = ["0.8", "0.9", "1", "1.1", "1.25", "1.5"] as const;

/** ST-1 (24.5 Talk mode). */
export function TalkModeSection({ preferences, edit, platform }: SectionProps) {
  return <Section title="Talk mode">
    <Row title="Talk shortcut" detail="Works anywhere in Matrix."><kbd className="voice-settings-kbd">{platform === "mac" ? "⌘ ⇧ Space" : "Ctrl+Shift+Space"}</kbd></Row>
    <Row title="Mode" detail="Hands-free listens until you pause; push-to-talk listens while held.">
      <Choice label="Talk mode" value={preferences.talk.turnMode} onChange={(turnMode) => edit({ talk: { turnMode } })}
        options={[{ value: "hands_free", label: "Hands-free" }, { value: "push_to_talk", label: "Push-to-talk" }]} />
    </Row>
    <Row title="Interrupt by speaking" detail="Start talking to stop a spoken reply.">
      <Switch label="Interrupt by speaking" checked={preferences.talk.interruptBySpeaking} onCheckedChange={(interruptBySpeaking) => edit({ talk: { interruptBySpeaking } })} />
    </Row>
  </Section>;
}

/** ST-2 (24.5 Voice and persona). Persona is the owner's control; the provider is never shown. */
export function VoicePersonaSection({ preferences, edit, supportsSpeed }: SectionProps & { supportsSpeed: boolean }) {
  return <Section title="Voice and persona">
    <Row title="Voice">
      <Choice label="Voice" value={preferences.voice.persona} onChange={(persona: VoicePersonaId) => edit({ voice: { persona } })}
        options={VOICE_PERSONAS.map((persona) => ({ value: persona.id, label: `${persona.label} · ${persona.tone}` }))} />
    </Row>
    <Row title="Speaking speed" detail={supportsSpeed ? undefined : "This voice speaks at its own pace for now."}>
      <Choice label="Speaking speed" disabled={!supportsSpeed} value={String(preferences.voice.speed) as (typeof SPEEDS)[number]}
        onChange={(speed) => edit({ voice: { speed: Number(speed) } })} options={SPEEDS.map((speed) => ({ value: speed, label: `${Number(speed).toFixed(speed.length > 3 ? 2 : 1)}×` }))} />
    </Row>
    <Row title="Captions" detail="Show live captions of what you and Matrix say.">
      <Switch label="Captions" checked={preferences.voice.captions} onCheckedChange={(captions) => edit({ voice: { captions } })} />
    </Row>
  </Section>;
}

/** ST-3 (24.5 Dictation). */
export function DictationSection({ preferences, edit, platform, onDevice }: SectionProps & { onDevice: boolean }) {
  const key = platform === "mac" ? "⌘E" : "Ctrl+Alt+E";
  return <Section title="Dictation">
    <Row title="Dictation" detail={onDevice ? "Runs on this computer with the model below, so your audio stays here." : "Turns your speech into text in any field. Audio goes to Matrix's speech service and is not kept."}>
      <Switch label="Dictation" checked={preferences.dictation.enabled} onCheckedChange={(enabled) => edit({ dictation: { enabled } })} />
    </Row>
    <Row title="Shortcut"><kbd className="voice-settings-kbd">{key}</kbd></Row>
    <Row title="Mode" detail={`Auto: tap ${key} to start and stop, or hold it while you talk.`}>
      <Segmented label="Dictation mode" value={preferences.dictation.mode} onChange={(mode) => edit({ dictation: { mode } })} disabled={!preferences.dictation.enabled}
        options={[{ value: "auto", label: "Auto" }, { value: "hold", label: "Hold" }, { value: "toggle", label: "Toggle" }]} />
    </Row>
  </Section>;
}

const LANGUAGES = [
  { value: "auto", label: "Auto-detect" }, { value: "en", label: "English" }, { value: "de", label: "German" }, { value: "fr", label: "French" },
  { value: "es", label: "Spanish" }, { value: "sv", label: "Swedish" }, { value: "fa", label: "Persian" },
] as const;

/** ST-4 (24.5 Speech model). On-device models arrive with the desktop speech layer; the reason is shown, never a hollow table. */
export function SpeechModelSection({ preferences, edit, onDeviceReason }: SectionProps & { onDeviceReason: string | null }) {
  return <Section title="Speech model" detail="Words appear as you speak." aside={
    <Segmented label="Speech engine" value={onDeviceReason ? "cloud" : preferences.speech.engine} onChange={(engine) => edit({ speech: { engine } })}
      options={[{ value: "on_device", label: "On this computer", disabled: Boolean(onDeviceReason) }, { value: "cloud", label: "Cloud" }]} />
  }>
    {onDeviceReason ? <Row title="On this computer" detail={onDeviceReason} /> : null}
    <Row title="Language" detail="The language you speak.">
      <Choice label="Language" value={LANGUAGES.some((language) => language.value === preferences.speech.language) ? preferences.speech.language : "auto"}
        onChange={(language) => edit({ speech: { language } })} options={LANGUAGES} />
    </Row>
  </Section>;
}

const SILENCE = [{ value: "10000", label: "10 seconds" }, { value: "30000", label: "30 seconds" }, { value: "60000", label: "1 minute" }, { value: "120000", label: "2 minutes" }, { value: "never", label: "Never" }] as const;

/** ST-6 (24.5 Privacy). */
export function PrivacySection({ preferences, edit, keepLocalReason }: SectionProps & { keepLocalReason: string | null }) {
  return <Section title="Privacy">
    <Row title="Keep audio on this computer" detail={keepLocalReason ?? "With on-device models, audio never leaves this computer."}>
      <Switch label="Keep audio on this computer" disabled={Boolean(keepLocalReason)} checked={!keepLocalReason && preferences.privacy.keepAudioOnComputer}
        onCheckedChange={(keepAudioOnComputer) => edit({ privacy: { keepAudioOnComputer }, ...(keepAudioOnComputer ? { speech: { engine: "on_device" } } : {}) })} />
    </Row>
    <Row title="Save transcripts to chat history" detail={preferences.privacy.saveTranscripts ? undefined : "Transcripts last only while you talk."}>
      <Switch label="Save transcripts to chat history" checked={preferences.privacy.saveTranscripts} onCheckedChange={(saveTranscripts) => edit({ privacy: { saveTranscripts } })} />
    </Row>
    <Row title="System-wide talk" badge="Later" detail="Talk to Matrix from any app on Mac, Windows and Linux.">
      <Switch label="System-wide talk" disabled checked={false} onCheckedChange={() => undefined} />
    </Row>
  </Section>;
}

export function silenceOptions() { return SILENCE; }
