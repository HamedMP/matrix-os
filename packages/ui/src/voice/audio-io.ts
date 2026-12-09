"use client";

import { floatToPcm16, pcm16ToFloat, rmsLevel } from "./pcm.js";

/** Capture is batched to 40 ms frames: small enough for a 120 ms barge-in VAD, 25 frames a second. */
const SEND_EVERY_MS = 40;

export interface MicCapture {
  /** True while the track is live: the orb never says "listening" otherwise. */
  isLive(): boolean;
  stop(): Promise<void>;
}

/**
 * Opens the microphone and calls `onChunk` with 16 kHz PCM16 every ~40 ms and
 * `onLevel` with the input level. Uses an AudioWorklet loaded from a Blob, and a
 * ScriptProcessor where worklets are unavailable. `onEnded` fires when the device
 * goes away or permission is revoked.
 */
export async function startMicCapture({ onChunk, onLevel, onEnded, deviceId }: {
  onChunk(pcm: Uint8Array): void; onLevel(level: number): void; onEnded(): void; deviceId?: string;
}): Promise<MicCapture> {
  const stream = await openMicStream(deviceId);
  let context: AudioContext | null = null;
  try {
    context = new AudioContext();
    return await captureFrom(stream, context, { onChunk, onLevel, onEnded });
  } catch (error: unknown) {
    // Setup failed after the browser granted the mic: never leave the device live.
    for (const each of stream.getTracks()) each.stop();
    await context?.close().catch((closeError: unknown) => console.warn("[voice] audio context close failed:", closeError instanceof Error ? closeError.name : typeof closeError));
    throw error;
  }
}

const MIC_CONSTRAINTS = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } as const;

/**
 * The chosen microphone, or the system default when the saved id does not resolve here
 * (device ids are per browser and origin, and preferences follow the owner across devices).
 */
async function openMicStream(deviceId: string | undefined): Promise<MediaStream> {
  if (!deviceId) return navigator.mediaDevices.getUserMedia({ audio: { ...MIC_CONSTRAINTS } });
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: { ...MIC_CONSTRAINTS, deviceId: { exact: deviceId } } });
  } catch (error: unknown) {
    const name = error instanceof Error ? error.name : "";
    if (name !== "OverconstrainedError" && name !== "NotFoundError") throw error;
    console.warn("[voice] saved microphone not found here; using the system default");
    return navigator.mediaDevices.getUserMedia({ audio: { ...MIC_CONSTRAINTS } });
  }
}

async function captureFrom(stream: MediaStream, context: AudioContext, { onChunk, onLevel, onEnded }: {
  onChunk(pcm: Uint8Array): void; onLevel(level: number): void; onEnded(): void;
}): Promise<MicCapture> {
  const track = stream.getAudioTracks()[0];
  const source = context.createMediaStreamSource(stream);
  const pending: Float32Array[] = [];
  let pendingSamples = 0;
  const batch = Math.round((context.sampleRate * SEND_EVERY_MS) / 1000);
  const accept = (block: Float32Array) => {
    pending.push(block);
    pendingSamples += block.length;
    if (pendingSamples < batch) return;
    const merged = new Float32Array(pendingSamples);
    let offset = 0;
    for (const part of pending) { merged.set(part, offset); offset += part.length; }
    pending.length = 0;
    pendingSamples = 0;
    onLevel(rmsLevel(merged));
    onChunk(floatToPcm16(merged, context.sampleRate));
  };

  let node: AudioNode;
  let workletUrl: string | null = null;
  try {
    workletUrl = URL.createObjectURL(new Blob([
      "class C extends AudioWorkletProcessor{process(i){const c=i[0]&&i[0][0];if(c)this.port.postMessage(c.slice(0));return true}}registerProcessor('matrix-capture',C);",
    ], { type: "text/javascript" }));
    await context.audioWorklet.addModule(workletUrl);
    const worklet = new AudioWorkletNode(context, "matrix-capture");
    worklet.port.onmessage = (event: MessageEvent<Float32Array>) => accept(event.data);
    node = worklet;
  } catch (error: unknown) {
    // A CSP without blob: worklets, or an older engine: fall back to the main-thread processor.
    console.warn("[voice] audio worklet unavailable:", error instanceof Error ? error.name : typeof error);
    const processor = context.createScriptProcessor(2048, 1, 1);
    processor.onaudioprocess = (event) => accept(event.inputBuffer.getChannelData(0).slice(0));
    node = processor;
  } finally {
    if (workletUrl) URL.revokeObjectURL(workletUrl);
  }
  const sink = context.createGain();
  sink.gain.value = 0;
  source.connect(node);
  node.connect(sink);
  sink.connect(context.destination);
  track?.addEventListener("ended", onEnded, { once: true });

  let stopped = false;
  return {
    isLive: () => !stopped && track?.readyState === "live",
    async stop() {
      if (stopped) return;
      stopped = true;
      track?.removeEventListener("ended", onEnded);
      for (const each of stream.getTracks()) each.stop();
      source.disconnect();
      node.disconnect();
      await context.close();
    },
  };
}

/** Sequential playback of reply audio; `flush` stops it at once (barge-in, interrupt). */
export interface ReplyPlayback {
  enqueue(pcm: Uint8Array, sampleRateHz: number): void;
  /** Milliseconds of the current reply already played. */
  playedMs(): number;
  isPlaying(): boolean;
  flush(): void;
  close(): Promise<void>;
}

/** Bounded at 10 s queued ahead of the play head; older replies never resume after a flush. */
export const MAX_PLAYBACK_AHEAD_MS = 10_000;

export function createReplyPlayback(onLevel: (level: number) => void, onIdle?: () => void): ReplyPlayback {
  const context = new AudioContext();
  const sources = new Set<AudioBufferSourceNode>();
  let playHead = 0;
  let startedAt = 0;
  return {
    enqueue(pcm, sampleRateHz) {
      const samples = pcm16ToFloat(pcm);
      if (samples.length === 0) return;
      const now = context.currentTime;
      if (playHead < now) { playHead = now; startedAt = now; }
      if ((playHead - now) * 1000 > MAX_PLAYBACK_AHEAD_MS) return;
      const buffer = context.createBuffer(1, samples.length, sampleRateHz);
      buffer.copyToChannel(samples, 0);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.onended = () => {
        if (!sources.delete(source) || sources.size > 0) return;
        onLevel(0);
        onIdle?.();
      };
      source.start(playHead);
      sources.add(source);
      playHead += buffer.duration;
      onLevel(rmsLevel(samples));
    },
    playedMs: () => Math.max(0, Math.round((context.currentTime - startedAt) * 1000)),
    isPlaying: () => sources.size > 0,
    flush() {
      for (const source of sources) {
        try { source.stop(); } catch (error: unknown) { console.warn("[voice] stop failed:", error instanceof Error ? error.name : typeof error); }
      }
      sources.clear();
      playHead = 0;
      onLevel(0);
    },
    async close() {
      this.flush();
      await context.close();
    },
  };
}
