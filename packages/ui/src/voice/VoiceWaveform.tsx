"use client";

/** A row of bars following an output (or input) level, 0..1 (Figma C1 waveform). Static at 0. */
export function VoiceWaveform({ level, bars = 48, tone = "#6e8a3c", height = 34, label }: { level: number; bars?: number; tone?: string; height?: number; label?: string }) {
  const clamped = Math.max(0, Math.min(1, level));
  return <span role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} className="matrix-voice-wave" style={{ height }}>
    {Array.from({ length: bars }, (_, index) => {
      const shape = 0.25 + 0.75 * Math.abs(Math.sin((index + 1) * 2.3) * Math.cos(index * 0.7));
      return <span key={index} style={{ background: tone, height: `${Math.round(4 + clamped * shape * (height - 4))}px` }} />;
    })}
  </span>;
}
