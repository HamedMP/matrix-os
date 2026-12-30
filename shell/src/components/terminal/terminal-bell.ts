// The terminal bell (spec 2772 T5): off, a short visual flash, or a short tone.
import type { TerminalBellMode } from "@/stores/terminal-settings";

const FLASH_MS = 150;
const TONE_SECONDS = 0.08;
const TONE_HZ = 880;
const TONE_GAIN = 0.05;
// A filter, not a background, so the flash shows over the xterm canvas.
const FLASH_FILTER = "brightness(1.4)";

// One pending flash per element; a WeakMap so closed panes need no cleanup.
const flashTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();
let audio: AudioContext | null = null;

function flash(element: HTMLElement): void {
  const pending = flashTimers.get(element);
  if (pending !== undefined) clearTimeout(pending);
  else element.dataset.terminalBellFilter = element.style.filter;
  element.style.filter = FLASH_FILTER;
  flashTimers.set(element, setTimeout(() => {
    flashTimers.delete(element);
    element.style.filter = element.dataset.terminalBellFilter ?? "";
    delete element.dataset.terminalBellFilter;
  }, FLASH_MS));
}

function tone(): void {
  const AudioContextCtor = globalThis.AudioContext;
  if (!AudioContextCtor) return;
  try {
    audio ??= new AudioContextCtor();
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.frequency.value = TONE_HZ;
    gain.gain.value = TONE_GAIN;
    oscillator.connect(gain);
    gain.connect(audio.destination);
    oscillator.start();
    oscillator.stop(audio.currentTime + TONE_SECONDS);
  } catch (error: unknown) {
    // Audio can be blocked until a user gesture; the bell is best effort.
    console.warn("[terminal] bell tone unavailable", error instanceof Error ? error.name : "unknown_error");
  }
}

export function ringTerminalBell(mode: TerminalBellMode, element: HTMLElement | null): void {
  if (mode === "visual") {
    if (element) flash(element);
    return;
  }
  if (mode === "sound") tone();
}
