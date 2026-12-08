"use client";

import { useSyncExternalStore } from "react";

/** Input/output levels change 25 times a second; only the waveform subscribes to them. */
let levels = { input: 0, output: 0 };
const listeners = new Set<() => void>();

export function setTalkLevels(next: { input: number; output: number }): void {
  if (next.input === levels.input && next.output === levels.output) return;
  levels = { input: next.input, output: next.output };
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener); }; }
const zero = { input: 0, output: 0 };

export function useTalkLevels(): { input: number; output: number } {
  return useSyncExternalStore(subscribe, () => levels, () => zero);
}
