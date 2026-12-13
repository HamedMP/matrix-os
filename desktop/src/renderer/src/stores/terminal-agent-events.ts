// One `/ws/terminal/events` connection per Electron renderer, for the selected
// Matrix computer: drives remote tab status dots and attention toasts. The
// trusted core injects the gateway Bearer header on the upgrade, so the URL
// carries no credential.
import { useEffect } from "react";
import { create } from "zustand";
import { useConnection } from "./connection";
import {
  createTerminalEventsClient,
  EMPTY_TERMINAL_EVENTS_STATE,
  type TerminalEventsSocket,
  type TerminalEventsState,
} from "@matrix-os/ui/terminal-agents";

type DesktopTerminalEvents = TerminalEventsState & { herdrOwner: string | null };
const EMPTY_DESKTOP_EVENTS: DesktopTerminalEvents = { ...EMPTY_TERMINAL_EVENTS_STATE, herdrOwner: null };
export const useTerminalAgentEvents = create<DesktopTerminalEvents>()(() => EMPTY_DESKTOP_EVENTS);

/** Same origin and runtime selection as the kernel `/ws` socket. */
export function buildTerminalEventsWsUrl(baseUrl: string, runtimeSlot: string): string {
  const url = `${baseUrl.replace(/\/+$/, "").replace(/^http/, "ws")}/ws/terminal/events`;
  return runtimeSlot === "primary" ? url : `${url}?runtime=${encodeURIComponent(runtimeSlot)}`;
}

let stopActive: (() => void) | null = null;

/**
 * Connect to the given computer's events stream, replacing any previous
 * connection. Returns a function that closes it and clears the state.
 */
export function wireTerminalAgentEvents(options: {
  baseUrl: string;
  runtimeSlot: string;
  herdr?: { owner: string; current(): boolean };
  createSocket?: (url: string) => TerminalEventsSocket;
}): () => void {
  stopActive?.();
  const legacyUrl = buildTerminalEventsWsUrl(options.baseUrl, options.runtimeSlot);
  const url = options.herdr ? `${legacyUrl}${legacyUrl.includes("?") ? "&" : "?"}scopes=herdr&sidebar=herdr` : legacyUrl;
  // A browser WebSocket has every member the client uses; DOM handler
  // signatures are only narrower in their `this` and event types.
  const createSocket = options.createSocket ?? ((target: string) => new WebSocket(target) as unknown as TerminalEventsSocket);
  let current = true;
  const client = createTerminalEventsClient({
    url: () => options.herdr?.current() === false ? null : url,
    createSocket,
    onState: (state) => {
      if (current && options.herdr?.current() !== false) {
        useTerminalAgentEvents.setState({ ...state, herdrOwner: options.herdr?.owner ?? null }, true);
      }
    },
  });
  const stop = () => {
    if (!current) return;
    current = false;
    client.stop();
    if (stopActive === stop) stopActive = null;
    useTerminalAgentEvents.setState(EMPTY_DESKTOP_EVENTS, true);
  };
  stopActive = stop;
  client.start();
  return stop;
}

/** The classic view and Studio take turns owning the single renderer stream. */
export function useLegacyTerminalAgentEvents(enabled: boolean) {
  const api = useConnection((s) => s.api);
  const platformHost = useConnection((s) => s.platformHost);
  const runtimeSlot = useConnection((s) => s.runtimeSlot);
  useEffect(() => {
    if (enabled && api) return wireTerminalAgentEvents({ baseUrl: platformHost, runtimeSlot });
  }, [enabled, api, platformHost, runtimeSlot]);
}
