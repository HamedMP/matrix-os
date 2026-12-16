/** Live microphone capture for Live Control: 16 kHz mono PCM16 in ~100 ms base64 chunks. */
export interface LiveControlMicCapture { stop(): void }
export interface LiveControlMic {
  isSupported(): boolean;
  start(input: { onChunk(base64: string): void; onLevel?(level: number): void }): Promise<LiveControlMicCapture>;
}

const WORKLET_ASSET_PATH = "audio-worklet-processor.js";
const WORKLET_NAME = "pcm16-processor";
/** One second of audio; a chunk beyond this is dropped rather than sent. */
const MAX_CHUNK_BYTES = 32_000;

/** Where the worklet sits next to the page. Rendering without a page (tests, server rendering) gets a placeholder base; no microphone can start there. */
export function resolveLiveControlWorkletUrl(documentUrl: string = typeof window === "undefined" ? "file:///" : window.location.href): string {
  return new URL(`./${WORKLET_ASSET_PATH}`, documentUrl).toString();
}

export function encodePcmChunk(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes);
  let binary = "";
  for (let offset = 0; offset < view.length; offset += 0x8000) binary += String.fromCharCode(...view.subarray(offset, offset + 0x8000));
  return btoa(binary);
}

/** Root-mean-square level of a PCM16 chunk, 0 to 1. */
export function pcmLevel(bytes: ArrayBuffer): number {
  const samples = new Int16Array(bytes);
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const sample of samples) sum += (sample / 0x8000) ** 2;
  return Math.min(1, Math.sqrt(sum / samples.length) * 4);
}

/**
 * Streams the microphone through the shell's existing PCM16 worklet. The stream
 * and audio context are released on `stop()` and whenever starting fails, so the
 * microphone is never left live.
 */
export function createLiveControlMic(options: { workletUrl?: string } = {}): LiveControlMic {
  return {
    isSupported: () => typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia) && typeof AudioWorkletNode !== "undefined",
    async start(input) {
      let stream: MediaStream | undefined;
      let context: AudioContext | undefined;
      let stopped = false;
      const release = () => {
        stopped = true;
        stream?.getTracks().forEach((track) => track.stop());
        void context?.close().catch((error: unknown) => { console.warn("[live-control] microphone context close failed", error instanceof Error ? error.name : "UnknownError"); });
      };
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
        context = new AudioContext({ sampleRate: 16_000 });
        await context.audioWorklet.addModule(options.workletUrl ?? resolveLiveControlWorkletUrl());
        const worklet = new AudioWorkletNode(context, WORKLET_NAME);
        worklet.port.onmessage = (event: MessageEvent) => {
          const bytes = (event.data as { type?: string; bytes?: unknown } | null)?.bytes;
          if (stopped || !(bytes instanceof ArrayBuffer) || bytes.byteLength === 0 || bytes.byteLength > MAX_CHUNK_BYTES) return;
          input.onLevel?.(pcmLevel(bytes));
          input.onChunk(encodePcmChunk(bytes));
        };
        context.createMediaStreamSource(stream).connect(worklet);
      } catch (error: unknown) {
        release();
        throw error;
      }
      return { stop: release };
    },
  };
}
