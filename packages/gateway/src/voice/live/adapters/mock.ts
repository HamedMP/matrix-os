import { randomUUID } from "node:crypto";
import type { VoiceMediaAdapter, VoiceMediaAdapterSession, VoiceAdapterEmit } from "../adapter.js";

const SAMPLE_RATE = 16_000;
const BYTES_PER_MS = (SAMPLE_RATE * 2) / 1000;
/** RMS on a 0..32767 scale above which a 20 ms frame counts as voiced. */
const VOICED_RMS = 900;
const MIN_UTTERANCE_MS = 240;
const END_SILENCE_MS = 600;
const MAX_ECHO_MS = 8_000;
/** Hands-free: an utterance with no pause ends here, so continuous input still gets a reply. */
const MAX_UTTERANCE_MS = 12_000;
const REPLY_DELAY_MS = 300;
const CHUNK_BYTES = 3_200; // 100 ms

export function assertMockAdapterAllowed(env: NodeJS.ProcessEnv): void {
  if (env.NODE_ENV === "production") throw new Error("The mock voice adapter is test-only");
}

function rms(pcm: Buffer): number {
  const samples = Math.floor(pcm.length / 2);
  if (samples === 0) return 0;
  let sum = 0;
  for (let index = 0; index < samples; index += 1) {
    const value = pcm.readInt16LE(index * 2);
    sum += value * value;
  }
  return Math.sqrt(sum / samples);
}

function tone(ms: number, hz = 440): Buffer {
  const samples = Math.floor((SAMPLE_RATE * ms) / 1000);
  const out = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) {
    const fade = Math.min(1, index / 400, (samples - index) / 400);
    out.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * index) / SAMPLE_RATE) * 6_000 * fade), index * 2);
  }
  return out;
}

function id(prefix: string): string {
  return `${prefix}${randomUUID().replaceAll("-", "")}`;
}

/**
 * Test and dev-build adapter: a real energy VAD on the caller's audio, then a
 * spoken echo of what it heard. Typed input gets a short tone. Refused when
 * NODE_ENV=production.
 */
export function createMockVoiceAdapter(env: NodeJS.ProcessEnv = process.env, timers: { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout } = globalThis): VoiceMediaAdapter {
  assertMockAdapterAllowed(env);
  return {
    id: "mock",
    audioLocality: "cloud",
    supportsSpeed: false,
    outputSampleRateHz: 16_000,
    async connect({ turnMode, emit, signal }) {
      return createMockSession(turnMode, emit, signal, timers);
    },
  };
}

function createMockSession(turnMode: "hands_free" | "push_to_talk", emit: VoiceAdapterEmit, signal: AbortSignal, timers: { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout }): VoiceMediaAdapterSession {
  let closed = false;
  let capturing = turnMode === "hands_free";
  let utterance: Buffer[] = [];
  let voicedMs = 0;
  let silenceMs = 0;
  let turnId = id("vturn_");
  let lastProvisionalAt = 0;
  const pending = new Set<ReturnType<typeof setTimeout>>();
  let replying: string | null = null;

  const later = (ms: number, run: () => void) => {
    const timer = timers.setTimeout(() => { pending.delete(timer); if (!closed) run(); }, ms);
    pending.add(timer);
  };
  const cancelPending = () => { for (const timer of pending) timers.clearTimeout(timer); pending.clear(); };

  const reply = (heard: string, audio: Buffer) => {
    const responseId = id("vresp_");
    replying = responseId;
    emit({ type: "state", state: "thinking" });
    later(REPLY_DELAY_MS, () => {
      emit({ type: "state", state: "speaking" });
      emit({ type: "response.segment", responseId, text: heard, final: true });
      for (let offset = 0; offset < audio.length; offset += CHUNK_BYTES) {
        emit({ type: "response.audio", responseId, data: audio.subarray(offset, offset + CHUNK_BYTES).toString("base64") });
      }
      replying = null;
      emit({ type: "state", state: "listening" });
    });
  };

  const finishUtterance = () => {
    const audio = Buffer.concat(utterance);
    const spokenMs = Math.round(voicedMs);
    utterance = [];
    voicedMs = 0;
    silenceMs = 0;
    const finished = turnId;
    turnId = id("vturn_");
    if (spokenMs < MIN_UTTERANCE_MS) return;
    const seconds = (spokenMs / 1000).toFixed(1);
    emit({ type: "transcript.final", turnId: finished, text: `(mock) ${seconds} s of speech` });
    reply(`I heard about ${seconds} seconds. This is the test voice repeating it back.`, audio.subarray(0, MAX_ECHO_MS * BYTES_PER_MS));
  };

  signal.addEventListener("abort", () => { closed = true; cancelPending(); }, { once: true });
  emit({ type: "state", state: "listening" });

  return {
    sendAudio(data) {
      if (closed || !capturing) return;
      const pcm = Buffer.from(data, "base64");
      const ms = pcm.length / BYTES_PER_MS;
      const voiced = rms(pcm) >= VOICED_RMS;
      if (voiced) {
        voicedMs += ms;
        silenceMs = 0;
        if (utterance.reduce((total, part) => total + part.length, 0) < MAX_ECHO_MS * BYTES_PER_MS) utterance.push(pcm);
        if (voicedMs - lastProvisionalAt >= 500) {
          lastProvisionalAt = voicedMs;
          emit({ type: "transcript.provisional", turnId, text: `Listening… ${(voicedMs / 1000).toFixed(1)} s` });
        }
        if (turnMode === "hands_free" && voicedMs >= MAX_UTTERANCE_MS) { lastProvisionalAt = 0; finishUtterance(); }
      } else if (voicedMs > 0) {
        silenceMs += ms;
        if (turnMode === "hands_free" && silenceMs >= END_SILENCE_MS) { lastProvisionalAt = 0; finishUtterance(); }
      }
    },
    setCapture(state) {
      if (closed) return;
      capturing = state === "started" || turnMode === "hands_free";
      if (state === "stopped" && turnMode === "push_to_talk") { lastProvisionalAt = 0; finishUtterance(); }
    },
    sendText(text) {
      if (closed) return;
      emit({ type: "transcript.final", turnId: id("vturn_"), text });
      reply(`You typed: ${text.slice(0, 200)}`, tone(600));
    },
    interrupt(responseId) {
      if (closed) return;
      cancelPending();
      emit({ type: "interrupted", responseId: replying ?? responseId });
      replying = null;
      emit({ type: "state", state: "listening" });
    },
    say(text) {
      if (closed) return;
      reply(text, tone(400, 523));
    },
    close() { closed = true; cancelPending(); },
  };
}
