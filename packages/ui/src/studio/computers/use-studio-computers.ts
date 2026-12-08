import { useSyncExternalStore } from "react";
import type { ComputersState, StudioComputersStore } from "./create-computers-store.js";

/** Subscribes to the renderer's computers store (interfaces: `useStudioComputers()`). */
export function useStudioComputers(store: StudioComputersStore): ComputersState {
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}
