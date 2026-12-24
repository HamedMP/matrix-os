/** RMS on a 0..32767 scale above which PCM16 audio counts as voiced; room noise and an open, silent mic sit well under it. */
export const VOICED_RMS = 900;

export function pcm16Rms(pcm: Buffer): number {
  const samples = Math.floor(pcm.length / 2);
  if (samples === 0) return 0;
  let sum = 0;
  for (let index = 0; index < samples; index += 1) {
    const value = pcm.readInt16LE(index * 2);
    sum += value * value;
  }
  return Math.sqrt(sum / samples);
}

/** One base64 PCM16 frame, already bounded by the frame schema. */
export function isVoicedPcm16(base64: string): boolean {
  return pcm16Rms(Buffer.from(base64, "base64")) >= VOICED_RMS;
}

/** Playing time of base64 PCM16 mono audio at `sampleRateHz`. */
export function pcm16DurationMs(base64: string, sampleRateHz: number): number {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  const bytes = Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
  return (bytes / 2 / sampleRateHz) * 1_000;
}
