"use client";

import { useEffect, useRef, useState } from "react";
import { Mic } from "lucide-react";
import type { VoicePreferences, VoicePreferencesPatch } from "@matrix-os/contracts/voice-preferences";
import { Choice, Row, Section } from "./controls.js";
import { SILENCE_OPTIONS } from "./silence-options.js";

const TEST_MS = 3_000;
const SYSTEM_DEFAULT = "default";
const MAX_DEVICES = 16;

/** Devices the browser lists; labels appear only after the owner allowed the mic once. */
function useInputDevices(): Array<{ value: string; label: string }> {
  const [devices, setDevices] = useState<Array<{ value: string; label: string }>>([]);
  useEffect(() => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) return;
    let active = true;
    const read = () => {
      void navigator.mediaDevices.enumerateDevices().then((all) => {
        if (!active) return;
        setDevices(all.filter((device) => device.kind === "audioinput" && device.deviceId && device.deviceId !== SYSTEM_DEFAULT).slice(0, MAX_DEVICES)
          .map((device, index) => ({ value: device.deviceId, label: device.label || `Microphone ${index + 1}` })));
      }, (error: unknown) => console.warn("[voice-settings] devices unavailable:", error instanceof Error ? error.name : typeof error));
    };
    read();
    navigator.mediaDevices.addEventListener?.("devicechange", read);
    return () => { active = false; navigator.mediaDevices.removeEventListener?.("devicechange", read); };
  }, []);
  return devices;
}

type TestState = { status: "idle" } | { status: "recording"; level: number } | { status: "playing" } | { status: "failed"; message: string };

/**
 * Records 3 s and plays it back on this computer; nothing is uploaded (ST-5). The
 * meter follows the input while recording. Every device is released at the end.
 */
function useMicTest(deviceId: string | null) {
  const [state, setState] = useState<TestState>({ status: "idle" });
  // Everything a test holds, so leaving Settings stops it: no playback after unmount.
  const active = useRef<{ cancelled: boolean; cleanup: () => void } | null>(null);
  useEffect(() => () => { active.current?.cleanup(); active.current = null; }, []);
  const run = async () => {
    if (state.status === "recording" || state.status === "playing" || active.current) return;
    const test = { cancelled: false, cleanup: () => { test.cancelled = true; } };
    active.current = test;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: deviceId ? { deviceId: { exact: deviceId } } : true });
    } catch (error: unknown) {
      active.current = null;
      console.warn("[voice-settings] mic test denied:", error instanceof Error ? error.name : typeof error);
      if (!test.cancelled) setState({ status: "failed", message: "Matrix can't use your microphone. Allow it in your browser or system settings." });
      return;
    }
    // Cleanup is installed the moment the mic is granted, so a setup failure can never leave it live.
    let frame = 0;
    let released = false;
    let context: AudioContext | null = null;
    let recorder: MediaRecorder | null = null;
    let stopTimer: ReturnType<typeof setTimeout> | null = null;
    // Played back through Web Audio: Electron's renderer CSP blocks `blob:` media URLs.
    let player: { context: AudioContext; source: AudioBufferSourceNode } | null = null;
    const release = () => {
      if (released) return;
      released = true;
      cancelAnimationFrame(frame);
      for (const track of stream.getTracks()) track.stop();
      void context?.close().catch((error: unknown) => console.warn("[voice-settings] mic test context close failed:", error instanceof Error ? error.name : typeof error));
    };
    const finish = () => {
      if (player) {
        const done = player;
        player = null;
        void done.context.close().catch((error: unknown) => console.warn("[voice-settings] playback close failed:", error instanceof Error ? error.name : typeof error));
      }
      if (active.current === test) active.current = null;
      if (!test.cancelled) setState({ status: "idle" });
    };
    test.cleanup = () => {
      test.cancelled = true;
      if (stopTimer) clearTimeout(stopTimer);
      if (recorder && recorder.state !== "inactive") recorder.stop();
      release();
      try { player?.source.stop(); } catch (error: unknown) { console.warn("[voice-settings] playback stop failed:", error instanceof Error ? error.name : typeof error); }
      finish();
    };
    if (test.cancelled) { test.cleanup(); return; }
    let analyser: AnalyserNode;
    const chunks: Blob[] = [];
    try {
      context = new AudioContext();
      analyser = context.createAnalyser();
      context.createMediaStreamSource(stream).connect(analyser);
      recorder = new MediaRecorder(stream);
    } catch (error: unknown) {
      console.warn("[voice-settings] mic test setup failed:", error instanceof Error ? error.name : typeof error);
      const leftSettings = test.cancelled;
      test.cleanup();
      if (!leftSettings) setState({ status: "failed", message: "The microphone test couldn't start. Try again." });
      return;
    }
    const activeRecorder = recorder;
    const samples = new Float32Array(analyser.fftSize);
    stopTimer = setTimeout(() => { if (activeRecorder.state !== "inactive") activeRecorder.stop(); }, TEST_MS);
    const meter = () => {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const sample of samples) sum += sample * sample;
      setState({ status: "recording", level: Math.min(1, Math.sqrt(sum / samples.length) * 6) });
      frame = requestAnimationFrame(meter);
    };
    activeRecorder.ondataavailable = (event) => { if (event.data.size > 0) chunks.push(event.data); };
    activeRecorder.onstop = () => {
      release();
      if (test.cancelled) return;
      setState({ status: "playing" });
      // The playback context is owned from construction, so every failure path closes it.
      let playback: AudioContext | null = null;
      void (async () => {
        playback = new AudioContext();
        const buffer = await playback.decodeAudioData(await new Blob(chunks, { type: activeRecorder.mimeType }).arrayBuffer());
        if (test.cancelled) { await playback.close(); return; }
        const source = playback.createBufferSource();
        source.buffer = buffer;
        source.connect(playback.destination);
        source.onended = finish;
        player = { context: playback, source };
        source.start();
      })().catch((error: unknown) => {
        console.warn("[voice-settings] playback failed:", error instanceof Error ? error.name : typeof error);
        if (playback && player?.context !== playback) {
          void playback.close().catch((closeError: unknown) => console.warn("[voice-settings] playback close failed:", closeError instanceof Error ? closeError.name : typeof closeError));
        }
        finish();
        if (!test.cancelled) setState({ status: "failed", message: "Matrix couldn't play the test back. Try again." });
      });
    };
    activeRecorder.start();
    meter();
  };
  return { state, run };
}

/** ST-5 (24.5 Microphone). */
export function MicrophoneSection({ preferences, edit }: { preferences: VoicePreferences; edit: (patch: VoicePreferencesPatch) => void }) {
  const devices = useInputDevices();
  const test = useMicTest(preferences.microphone.deviceId);
  const level = test.state.status === "recording" ? test.state.level : 0;
  const silence = preferences.microphone.stopAfterSilenceMs;
  return <Section title="Microphone">
    <Row title="Input" detail={test.state.status === "failed" ? test.state.message : "Follows your system setting unless you pick one."}>
      <Choice label="Microphone" value={preferences.microphone.deviceId ?? SYSTEM_DEFAULT}
        onChange={(deviceId) => edit({ microphone: { deviceId: deviceId === SYSTEM_DEFAULT ? null : deviceId } })}
        options={[{ value: SYSTEM_DEFAULT, label: "System default" }, ...devices]} />
      <span className="voice-settings-meter" aria-hidden="true">
        {[0.2, 0.45, 0.7, 0.95, 0.6].map((weight, index) => <span key={index} style={{ height: `${4 + Math.round(level * weight * 14)}px` }} />)}
      </span>
      <button type="button" className="voice-settings-button" onClick={() => { void test.run(); }} disabled={test.state.status === "recording" || test.state.status === "playing"}>
        <Mic size={12} aria-hidden="true" />{test.state.status === "recording" ? "Listening…" : test.state.status === "playing" ? "Playing…" : "Test"}
      </button>
    </Row>
    <Row title="Stop after silence" detail="Ends dictation when you stop talking.">
      <Choice label="Stop after silence" value={silence === null ? "never" : String(silence) as "10000"}
        onChange={(value) => edit({ microphone: { stopAfterSilenceMs: value === "never" ? null : (Number(value) as 10_000) } })} options={SILENCE_OPTIONS} />
    </Row>
  </Section>;
}
