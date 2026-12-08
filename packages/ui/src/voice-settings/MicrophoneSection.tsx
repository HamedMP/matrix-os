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
  const cancel = useRef<(() => void) | null>(null);
  useEffect(() => () => cancel.current?.(), []);
  const run = async () => {
    if (state.status === "recording" || state.status === "playing") return;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: deviceId ? { deviceId: { exact: deviceId } } : true });
    } catch (error: unknown) {
      console.warn("[voice-settings] mic test denied:", error instanceof Error ? error.name : typeof error);
      setState({ status: "failed", message: "Matrix can't use your microphone. Allow it in your browser or system settings." });
      return;
    }
    const context = new AudioContext();
    const analyser = context.createAnalyser();
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    let frame = 0;
    let stopped = false;
    const release = () => {
      if (stopped) return;
      stopped = true;
      cancelAnimationFrame(frame);
      for (const track of stream.getTracks()) track.stop();
      void context.close();
    };
    cancel.current = () => { if (recorder.state !== "inactive") recorder.stop(); release(); };
    const meter = () => {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const sample of samples) sum += sample * sample;
      setState({ status: "recording", level: Math.min(1, Math.sqrt(sum / samples.length) * 6) });
      frame = requestAnimationFrame(meter);
    };
    recorder.ondataavailable = (event) => { if (event.data.size > 0) chunks.push(event.data); };
    recorder.onstop = () => {
      release();
      const url = URL.createObjectURL(new Blob(chunks, { type: recorder.mimeType }));
      const audio = new Audio(url);
      setState({ status: "playing" });
      const done = () => { URL.revokeObjectURL(url); setState({ status: "idle" }); };
      audio.onended = done;
      void audio.play().catch((error: unknown) => {
        console.warn("[voice-settings] playback failed:", error instanceof Error ? error.name : typeof error);
        done();
      });
    };
    recorder.start();
    meter();
    setTimeout(() => { if (recorder.state !== "inactive") recorder.stop(); }, TEST_MS);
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
