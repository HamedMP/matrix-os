/** 16 kHz mono PCM16: 32 bytes per millisecond. */
export const INPUT_SAMPLE_RATE = 16_000;
export const INPUT_BYTES_PER_MS = 32;

/** Averages a float block down to 16 kHz and converts it to little-endian PCM16. */
export function floatToPcm16(input: Float32Array, inputRate: number, outputRate = INPUT_SAMPLE_RATE): Uint8Array {
  const ratio = inputRate / outputRate;
  const length = Math.floor(input.length / ratio);
  const out = new Uint8Array(length * 2);
  const view = new DataView(out.buffer);
  for (let index = 0; index < length; index += 1) {
    const start = Math.floor(index * ratio);
    const end = Math.max(start + 1, Math.floor((index + 1) * ratio));
    let sum = 0;
    for (let at = start; at < end && at < input.length; at += 1) sum += input[at]!;
    const sample = Math.max(-1, Math.min(1, sum / (end - start)));
    view.setInt16(index * 2, Math.round(sample < 0 ? sample * 0x8000 : sample * 0x7fff), true);
  }
  return out;
}

export function pcm16ToFloat(bytes: Uint8Array): Float32Array<ArrayBuffer> {
  const samples = Math.floor(bytes.length / 2);
  const view = new DataView(bytes.buffer, bytes.byteOffset, samples * 2);
  const out = new Float32Array(samples);
  for (let index = 0; index < samples; index += 1) out[index] = view.getInt16(index * 2, true) / 0x8000;
  return out;
}

/** Root-mean-square level, 0..1, for the waveform and the barge-in VAD. */
export function rmsLevel(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / samples.length);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  return btoa(binary);
}

export function base64ToBytes(data: string): Uint8Array {
  const binary = atob(data);
  const out = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) out[index] = binary.charCodeAt(index);
  return out;
}

/**
 * Audio captured before the session is `ready` (TK-2): kept in order up to 3 s of
 * 16 kHz PCM16 (96 000 bytes); beyond that the oldest audio is dropped. Drained once.
 */
export class PreRollBuffer {
  private chunks: Uint8Array[] = [];
  private bytes = 0;
  private dropped = 0;
  constructor(private readonly maxBytes: number) {}

  push(chunk: Uint8Array): void {
    this.chunks.push(chunk);
    this.bytes += chunk.length;
    while (this.bytes > this.maxBytes && this.chunks.length > 0) {
      const oldest = this.chunks.shift()!;
      this.bytes -= oldest.length;
      this.dropped += oldest.length;
    }
  }

  /** Everything kept, oldest first; the buffer is empty afterwards. */
  drain(): Uint8Array[] {
    const out = this.chunks;
    this.chunks = [];
    this.bytes = 0;
    return out;
  }

  get size(): number { return this.bytes; }
  get droppedBytes(): number { return this.dropped; }
}
