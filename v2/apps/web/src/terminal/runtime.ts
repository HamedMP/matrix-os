import { useSyncExternalStore } from "react";

import type { PaneState } from "./xterm-host";

const states = new Map<string, PaneState>();
const listeners = new Set<() => void>();
let version = 0;

export const setPaneState = (paneId: string, state: PaneState | null) => {
  const before = states.get(paneId);
  if (state === null) {
    if (!states.delete(paneId)) return;
  } else {
    if (before?.kind === state.kind && state.kind !== "ended") return;
    states.set(paneId, state);
  }
  version++;
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const usePaneState = (paneId: string) => useSyncExternalStore(subscribe, () => states.get(paneId));

export const useRuntimeVersion = () => useSyncExternalStore(subscribe, () => version);

export const paneState = (paneId: string) => states.get(paneId);

export const endLabel = (state: Extract<PaneState, { kind: "ended" }>) => {
  const { reason, exitCode } = state.end;
  if (reason === "exited") return exitCode === null || exitCode === 0 ? "Exited" : `Exited with code ${exitCode}`;
  if (reason === "ended") return "Ended";
  if (reason === "engine-restarted") return "The terminal engine restarted";
  return "This terminal is no longer running";
};
