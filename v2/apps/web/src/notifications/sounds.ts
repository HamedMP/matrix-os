import type { NotificationSound } from "@mos/contracts";

type Note = {
  readonly frequency: number;
  readonly glideTo?: number;
  readonly at: number;
  readonly length: number;
  readonly wave: OscillatorType;
  readonly gain: number;
};

export const soundLabels: Readonly<Record<NotificationSound, string>> = {
  chime: "Chime",
  ping: "Ping",
  pop: "Pop",
  tick: "Soft tick",
  low: "Low",
  none: "None",
};

const tones: Readonly<Record<Exclude<NotificationSound, "none">, readonly Note[]>> = {
  chime: [
    { frequency: 1046.5, at: 0, length: 0.5, wave: "sine", gain: 0.5 },
    { frequency: 1568, at: 0.09, length: 0.6, wave: "sine", gain: 0.42 },
  ],
  ping: [
    { frequency: 1760, at: 0, length: 0.45, wave: "sine", gain: 0.5 },
    { frequency: 3520, at: 0, length: 0.18, wave: "sine", gain: 0.06 },
  ],
  pop: [{ frequency: 640, glideTo: 240, at: 0, length: 0.14, wave: "sine", gain: 0.75 }],
  tick: [
    { frequency: 2100, at: 0, length: 0.05, wave: "triangle", gain: 0.3 },
    { frequency: 1300, at: 0, length: 0.09, wave: "sine", gain: 0.22 },
  ],
  low: [
    { frequency: 523.25, at: 0, length: 0.26, wave: "triangle", gain: 0.42 },
    { frequency: 392, at: 0.13, length: 0.42, wave: "triangle", gain: 0.42 },
  ],
};

let context: AudioContext | null = null;
let lastPlayedAt = 0;
const minimumGapMs = 250;

const audio = () => {
  if (context === null) context = new AudioContext();
  return context;
};

const schedule = (ctx: AudioContext, output: AudioNode, note: Note, start: number) => {
  const oscillator = ctx.createOscillator();
  const envelope = ctx.createGain();
  oscillator.type = note.wave;
  oscillator.frequency.setValueAtTime(note.frequency, start + note.at);
  if (note.glideTo !== undefined) {
    oscillator.frequency.exponentialRampToValueAtTime(note.glideTo, start + note.at + note.length);
  }
  envelope.gain.setValueAtTime(0.0001, start + note.at);
  envelope.gain.linearRampToValueAtTime(note.gain, start + note.at + 0.008);
  envelope.gain.exponentialRampToValueAtTime(0.0001, start + note.at + note.length);
  oscillator.connect(envelope).connect(output);
  oscillator.start(start + note.at);
  oscillator.stop(start + note.at + note.length + 0.02);
};

export const playSound = (sound: NotificationSound, volume: number) => {
  if (sound === "none" || volume <= 0 || typeof AudioContext === "undefined") return;
  const now = Date.now();
  if (now - lastPlayedAt < minimumGapMs) return;
  lastPlayedAt = now;
  const ctx = audio();
  if (ctx.state === "suspended") {
    ctx.resume().catch((error: unknown) => {
      if (!(error instanceof DOMException)) throw error;
      console.warn("notification sound blocked until the page is used", error.name);
    });
  }
  const master = ctx.createGain();
  master.gain.value = volume * volume;
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = 6000;
  master.connect(filter).connect(ctx.destination);
  const start = ctx.currentTime + 0.01;
  for (const note of tones[sound]) schedule(ctx, master, note, start);
};
