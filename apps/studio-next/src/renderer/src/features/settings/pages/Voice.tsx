import type { VoicePreferences, VoicePreferencesPatch } from "@matrix-os/contracts/voice-preferences";
import { Mic } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button, InfoTip, Kbd, Pill, SegmentedControl, Select, SettingsRow, Switch, type SelectOption } from "@matrix-os/studio-ui";
import { formatKeys, IS_MAC } from "@/platform/keys";
import { fixtureActive } from "@/platform/launch";
import { allCommands } from "@/shell/commands";
import { notify } from "@/platform/notifications";
import { SettingsRequestError } from "../data/api";
import { useLocalP1 } from "../data/local-p1";
import { fetchVoiceCapabilities, fetchVoicePrefs, patchVoicePrefs, type VoiceCapabilities } from "../data/prefs-api";
import { keysFromEvent } from "../data/shortcuts";
import { useRemote } from "../data/use-remote";
import { Card, Section, SkeletonRows } from "../parts";

/** FIXTURE (`?fixture=figma`): the defaults drawn in 24.5. */
const FIXTURE: VoicePreferences = {
  version: 1, revision: 0,
  talk: { turnMode: "hands_free", interruptBySpeaking: true },
  voice: { persona: "juniper", speed: 1, captions: true },
  dictation: { enabled: true, mode: "auto" },
  speech: { engine: "on_device", modelId: "parakeet-unified-en", language: "auto" },
  microphone: { deviceId: null, stopAfterSilenceMs: 60_000 },
  privacy: { keepAudioOnComputer: true, saveTranscripts: true },
};

/**
 * FIXTURE catalog (gap: no route lists or downloads on-device speech models; the desktop host's
 * speech engine owns that). The table shows what 24.5 offers; "In use" follows the owner's modelId.
 */
const MODELS = [
  { id: "parakeet-unified-en", name: "Parakeet Unified EN", note: "English only. Words appear as you speak.", quality: "Excellent", size: "731 MB", recommended: true },
  { id: "parakeet-tdt-v3", name: "Parakeet TDT v3", note: "Fast. 25 European languages.", quality: "Very good", size: "740 MB" },
  { id: "whisper-large-v3-turbo", name: "Whisper Large v3 Turbo", note: "About 100 languages. Slow without a GPU.", quality: "Very good", size: "886 MB" },
  { id: "sensevoice", name: "SenseVoice", note: "Fast. Chinese, Japanese and Korean.", quality: "Good", size: "253 MB" },
  { id: "whisper-tiny", name: "Whisper Tiny", note: "Smallest download. Good for trying dictation.", quality: "Fair", size: "46 MB" },
] as const;

const TURN: SelectOption<"hands_free" | "push_to_talk">[] = [{ value: "hands_free", label: "Hands-free" }, { value: "push_to_talk", label: "Hold to talk" }];
const SPEEDS: SelectOption<string>[] = ["0.8", "0.9", "1", "1.1", "1.25", "1.5"].map((value) => ({ value, label: `${Number(value).toFixed(1).replace(/\.0$/, ".0")}×` }));
const LANGUAGES: SelectOption<string>[] = [
  { value: "auto", label: "Auto-detect" }, { value: "en", label: "English" }, { value: "de", label: "German" }, { value: "fr", label: "French" },
  { value: "es", label: "Spanish" }, { value: "sv", label: "Swedish" }, { value: "fa", label: "Persian" }, { value: "zh", label: "Chinese" }, { value: "ja", label: "Japanese" },
];
const SILENCE: SelectOption<string>[] = [
  { value: "10000", label: "10 seconds" }, { value: "30000", label: "30 seconds" }, { value: "60000", label: "1 minute" }, { value: "120000", label: "2 minutes" }, { value: "never", label: "Never" },
];
const TALK_KEYS: SelectOption<string>[] = [
  { value: "mod+shift+space", label: formatKeys("mod+shift+space", IS_MAC) },
  { value: "alt+space", label: formatKeys("alt+space", IS_MAC) },
  { value: "mod+shift+t", label: formatKeys("mod+shift+t", IS_MAC) },
];

/**
 * 24.5 Settings · Voice (`3127:74000`). Real data: the owner's voice preferences (`/api/voice/preferences`,
 * If-Match revision) and the computer's voices (`/api/voice/capabilities`). Shortcuts stay on this device;
 * the on-device model list is a FIXTURE until a speech-model route exists.
 */
export function VoicePage() {
  const fixture = fixtureActive("figma");
  const remote = useRemote("voice", fetchVoicePrefs, !fixture);
  const caps = useRemote<VoiceCapabilities | null>("voice-caps", fetchVoiceCapabilities, !fixture);
  const local = useLocalP1();
  const prefs = fixture ? FIXTURE : remote.data;
  const busy = useRef(false);

  const change = async (patch: VoicePreferencesPatch) => {
    if (!prefs || busy.current) return;
    if (fixture) { notify({ tone: "info", title: "Design fixture", body: "Nothing changed." }); return; }
    busy.current = true;
    const before = prefs;
    remote.set(merge(prefs, patch));
    try {
      remote.set(await patchVoicePrefs(before.revision, patch));
    } catch (error: unknown) {
      remote.set(before);
      const conflict = error instanceof SettingsRequestError && error.status === 409;
      if (conflict) void remote.reload();
      notify({ id: "voice-prefs", tone: "error", title: "Couldn't save", body: conflict ? "Changed on another device. Showing the latest." : "Try again in a moment." });
    } finally {
      busy.current = false;
    }
  };

  if (!prefs) {
    return (
      <Section title="Talk mode">
        <Card>{remote.status === "loading" ? <SkeletonRows count={3} height={56} /> : (
          <p className="type-small m-0 px-4 py-3.5 text-text-muted">{remote.status === "missing" ? "This computer doesn't keep voice settings yet. Update it to change them." : "Couldn't read voice settings. Try again in a moment."}</p>
        )}</Card>
      </Section>
    );
  }

  const personas: SelectOption<string>[] = (caps.data?.talk.personas.length ? caps.data.talk.personas : [{ id: "juniper", label: "Juniper", tone: "warm" }])
    .map((persona) => ({ value: persona.id, label: `${persona.label} · ${persona.tone}` }));
  const onDevice = prefs.speech.engine === "on_device";

  // Talk and dictation run where voice is registered (Matrix on the web and phone today); this app adds a mic once it registers voice.dictate.
  const voiceHere = fixture || allCommands().some((command) => command.id === "voice.dictate");

  return (
    <div className="flex flex-col gap-7">
      <Section
        title="Talk mode"
        action={voiceHere ? undefined : <span className="flex items-center gap-2"><Pill tone="neutral">Not in this app yet</Pill><InfoTip label="About voice here">These settings are kept on your Main computer and used wherever you talk to Matrix. This app gets a mic in chat once voice arrives here.</InfoTip></span>}
      >
        <Card label="Talk mode">
          <SettingsRow title="Talk shortcut" description="Works anywhere in Matrix." control={<Select label="Talk shortcut" value={local.talkShortcut} options={TALK_KEYS} onChange={(value) => local.set("talkShortcut", value)} />} />
          <SettingsRow title="Mode" description="Hands-free or hold to talk." control={<Select label="Talk mode" value={prefs.talk.turnMode} options={TURN} onChange={(turnMode) => void change({ talk: { turnMode } })} />} />
          <SettingsRow title="Interrupt by speaking" description="Start talking to stop a spoken reply." control={<Switch label="Interrupt by speaking" checked={prefs.talk.interruptBySpeaking} onChange={(on) => void change({ talk: { interruptBySpeaking: on } })} />} />
        </Card>
      </Section>

      <Section title="Voice and persona">
        <Card label="Voice and persona">
          <SettingsRow title="Voice" control={<Select label="Voice" value={prefs.voice.persona} options={personas} onChange={(persona) => void change({ voice: { persona: persona as VoicePreferences["voice"]["persona"] } })} />} />
          <SettingsRow title="Speaking speed" control={<Select label="Speaking speed" value={String(prefs.voice.speed)} options={SPEEDS} onChange={(value) => void change({ voice: { speed: Number(value) } })} />} />
          <SettingsRow title="Captions" description="Show live speech captions." control={<Switch label="Captions" checked={prefs.voice.captions} onChange={(on) => void change({ voice: { captions: on } })} />} />
        </Card>
      </Section>

      <Section title="Dictation">
        <Card label="Dictation">
          <SettingsRow title="Dictation" description={onDevice ? "Runs locally · audio stays on device." : "Runs in the cloud · nothing is kept."} control={<Switch label="Dictation" checked={prefs.dictation.enabled} onChange={(on) => void change({ dictation: { enabled: on } })} />} />
          <SettingsRow title="Shortcut" control={<ShortcutCapture value={local.dictationShortcut} onChange={(keys) => local.set("dictationShortcut", keys)} />} />
          <SettingsRow
            title="Mode"
            description={`Tap ${formatKeys(local.dictationShortcut, IS_MAC)} to toggle, or hold to talk.`}
            control={<SegmentedControl label="Dictation mode" value={prefs.dictation.mode} options={[{ value: "auto", label: "Auto" }, { value: "hold", label: "Hold" }, { value: "toggle", label: "Toggle" }]} onChange={(mode) => void change({ dictation: { mode } })} />}
          />
        </Card>
      </Section>

      <Section
        title="Speech model"
        description="Words appear as you speak."
        action={<SegmentedControl label="Where speech runs" value={prefs.speech.engine} options={[{ value: "on_device", label: "On this computer" }, { value: "cloud", label: "Cloud" }]} onChange={(engine) => void change({ speech: { engine } })} />}
      >
        <Card label="Speech model">
          {onDevice ? <ModelTable inUse={prefs.speech.modelId} /> : null}
          <SettingsRow title="Language" description="Spoken language." control={<Select label="Language" value={prefs.speech.language} options={LANGUAGES.some((option) => option.value === prefs.speech.language) ? LANGUAGES : [...LANGUAGES, { value: prefs.speech.language, label: prefs.speech.language }]} onChange={(language) => void change({ speech: { language } })} />} />
        </Card>
      </Section>

      <Section title="Microphone">
        <Card label="Microphone">
          <SettingsRow title="Input" description="Follows your system setting unless you pick one." control={<MicInput deviceId={prefs.microphone.deviceId} onChange={(deviceId) => void change({ microphone: { deviceId } })} />} />
          <SettingsRow
            title="Stop after silence"
            description="Ends dictation when you stop talking."
            control={<Select label="Stop after silence" value={prefs.microphone.stopAfterSilenceMs === null ? "never" : String(prefs.microphone.stopAfterSilenceMs)} options={SILENCE} onChange={(value) => void change({ microphone: { stopAfterSilenceMs: value === "never" ? null : Number(value) as 10_000 | 30_000 | 60_000 | 120_000 } })} />}
          />
        </Card>
      </Section>

      <Section title="Privacy">
        <Card label="Privacy">
          <SettingsRow title="Keep audio on this computer" description="With on-device models, audio never leaves this computer." control={<Switch label="Keep audio on this computer" checked={prefs.privacy.keepAudioOnComputer} onChange={(on) => void change({ privacy: { keepAudioOnComputer: on } })} />} />
          <SettingsRow title="Save transcripts to chat history" control={<Switch label="Save transcripts to chat history" checked={prefs.privacy.saveTranscripts} onChange={(on) => void change({ privacy: { saveTranscripts: on } })} />} />
          <SettingsRow title="System-wide talk (later)" description="Global hotkey across all apps." control={<Switch label="System-wide talk" checked={false} disabled onChange={() => undefined} />} />
        </Card>
      </Section>
    </div>
  );
}

function merge(prefs: VoicePreferences, patch: VoicePreferencesPatch): VoicePreferences {
  return {
    ...prefs,
    talk: { ...prefs.talk, ...patch.talk }, voice: { ...prefs.voice, ...patch.voice }, dictation: { ...prefs.dictation, ...patch.dictation },
    speech: { ...prefs.speech, ...patch.speech }, microphone: { ...prefs.microphone, ...patch.microphone }, privacy: { ...prefs.privacy, ...patch.privacy },
  };
}

const MODEL_COLS = "grid grid-cols-[minmax(0,1fr)_92px_86px_96px] items-center gap-3 px-4";

function ModelTable({ inUse }: { inUse: string | null }) {
  const download = (name: string) => notify({ id: "speech-model", tone: "info", title: `${name} isn't downloadable here yet`, body: "On-device models arrive with the desktop speech engine." });
  return (
    <div role="table" aria-label="Speech models" className="border-b border-border-default">
      <div role="row" className={`${MODEL_COLS} h-8 border-b border-border-default bg-surface-sunken`}>
        <span role="columnheader" className="type-caption flex items-center gap-1 text-text-faint">Model<InfoTip label="About models">Sample list: this build can't list or download on-device models yet.</InfoTip></span>
        <span role="columnheader" className="type-caption text-text-faint">Quality</span>
        <span role="columnheader" className="type-caption text-text-faint">Size</span>
        <span />
      </div>
      {MODELS.map((model) => (
        <div role="row" key={model.id} className={`${MODEL_COLS} min-h-[42px] py-1.5`}>
          <span className="flex min-w-0 flex-col">
            <span className="flex items-center gap-2">
              <span className="type-body-medium truncate text-text-primary">{model.name}</span>
              {"recommended" in model ? <Pill tone="neutral">Recommended</Pill> : null}
            </span>
            <span className="type-small truncate text-text-muted">{model.note}</span>
          </span>
          <span className="type-small text-text-primary">{model.quality}</span>
          <span className="type-mono text-text-muted">{model.size}</span>
          <span className="justify-self-end">
            {inUse === model.id ? <Pill tone="done">In use</Pill> : (
              <Button size="sm" variant="outline" onClick={() => download(model.name)}>Download</Button>
            )}
          </span>
        </div>
      ))}
    </div>
  );
}

/** Dictation shortcut: Kbd + Change; the next chord with a modifier becomes the shortcut, Esc cancels. */
function ShortcutCapture({ value, onChange }: { value: string; onChange(keys: string): void }) {
  const [listening, setListening] = useState(false);
  useEffect(() => {
    if (!listening) return;
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") { setListening(false); return; }
      const keys = keysFromEvent(event, IS_MAC);
      if (keys && /(mod|ctrl|alt)\+/.test(keys)) { onChange(keys); setListening(false); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [listening, onChange]);
  return (
    <span className="flex items-center gap-2">
      {listening ? <span className="type-small text-text-muted">Press keys…</span> : <Kbd>{formatKeys(value, IS_MAC)}</Kbd>}
      <Button size="sm" variant="ghost" onClick={() => setListening((on) => !on)}>{listening ? "Cancel" : "Change"}</Button>
    </span>
  );
}

/** Microphone picker from the system's audio inputs, plus a 3 s level test. */
function MicInput({ deviceId, onChange }: { deviceId: string | null; onChange(deviceId: string | null): void }) {
  const [inputs, setInputs] = useState<SelectOption<string>[]>([]);
  const [level, setLevel] = useState<number | null>(null);
  useEffect(() => {
    const media = typeof navigator === "undefined" ? undefined : navigator.mediaDevices;
    if (!media?.enumerateDevices) return;
    let cancelled = false;
    media.enumerateDevices().then((devices) => {
      if (cancelled) return;
      setInputs(devices.filter((device) => device.kind === "audioinput" && device.deviceId && device.deviceId !== "default" && device.label)
        .slice(0, 24).map((device) => ({ value: device.deviceId, label: device.label.slice(0, 60) })));
    }, (error: unknown) => console.warn("[settings] audio inputs unavailable", error instanceof Error ? error.name : typeof error));
    return () => { cancelled = true; };
  }, []);

  const test = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: deviceId ? { deviceId: { exact: deviceId } } : true });
      const context = new AudioContext();
      const analyser = context.createAnalyser();
      context.createMediaStreamSource(stream).connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      const started = performance.now();
      const tick = () => {
        analyser.getByteTimeDomainData(data);
        let peak = 0;
        for (const sample of data) peak = Math.max(peak, Math.abs(sample - 128));
        setLevel(Math.min(1, peak / 64));
        if (performance.now() - started < 3000) requestAnimationFrame(tick);
        else { stream.getTracks().forEach((track) => track.stop()); void context.close(); setLevel(null); }
      };
      tick();
    } catch (error: unknown) {
      console.warn("[settings] microphone test failed", error instanceof Error ? error.name : typeof error);
      notify({ id: "mic-test", tone: "error", title: "Couldn't use the microphone", body: "Allow microphone access for Matrix in system settings." });
    }
  };

  const options: SelectOption<string>[] = [{ value: "system", label: "System default" }, ...inputs];
  if (deviceId && !options.some((option) => option.value === deviceId)) options.push({ value: deviceId, label: "Saved microphone" });
  return (
    <span className="flex items-center gap-2">
      <Select label="Microphone" value={deviceId ?? "system"} options={options} onChange={(value) => onChange(value === "system" ? null : value)} />
      <Meter level={level} />
      <Button size="sm" variant="outline" icon={Mic} onClick={() => void test()}>Test</Button>
    </span>
  );
}

function Meter({ level }: { level: number | null }) {
  const bars = [0.35, 0.6, 0.85, 0.5, 0.3];
  return (
    <span aria-hidden className="flex h-3.5 items-end gap-[2px]">
      {bars.map((height, index) => (
        <span key={index} className="w-[2px] rounded-full bg-status-done" style={{ height: `${Math.max(15, (level === null ? height * 0.6 : Math.min(1, level * (0.6 + height))) * 100)}%`, opacity: level === null ? 0.45 : 1 }} />
      ))}
    </span>
  );
}
