import { create } from "zustand";
import { onEvent } from "../lib/operator";

export type BrowserRouteState = "connected" | "reconnecting" | "lost";

const MAX_COMPUTERS = 32;

/** Each computer's routed-Browser route state, as the main process reports it (runtime slot → state). */
export const useBrowserRouteState = create<{ states: Record<string, BrowserRouteState> }>(() => ({ states: {} }));

let wired = 0;
let stopListening: (() => void) | null = null;

/**
 * Listens for `browser:route-state` while any Browser is mounted (one shared listener).
 * The returned function lets go; when the last Browser lets go, every state is forgotten.
 */
export function wireBrowserRouteState(): () => void {
  wired += 1;
  stopListening ??= listen();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    wired -= 1;
    if (wired > 0) return;
    stopListening?.();
    stopListening = null;
    useBrowserRouteState.setState({ states: {} });
  };
}

function listen(): () => void {
  return onEvent("browser:route-state", (event) => {
    useBrowserRouteState.setState((current) => {
      const { [event.computerId]: _previous, ...rest } = current.states;
      const entries = Object.entries(rest);
      // Newest last; the oldest computer gives way at the cap.
      const kept = entries.slice(Math.max(0, entries.length - (MAX_COMPUTERS - 1)));
      return { states: { ...Object.fromEntries(kept), [event.computerId]: event.state } };
    });
  });
}
