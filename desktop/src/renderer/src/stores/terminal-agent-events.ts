// One `/ws/terminal/events` connection per Electron renderer, for the selected
// Matrix computer: drives remote tab status dots and attention toasts. The
// trusted core injects the gateway Bearer header on the upgrade, so the URL
// carries no credential.
import { isHostedAdoptedHerdrWorkspaceId } from "@matrix-os/contracts/herdr-terminals";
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

let active: { owner: string | null; stop(preserveOrdinary: boolean): void } | null = null;

function clearScope(preserveOrdinary: boolean) {
  if (!preserveOrdinary) {
    useTerminalAgentEvents.setState(EMPTY_DESKTOP_EVENTS, true);
    return;
  }
  const state = useTerminalAgentEvents.getState();
  const tabs = Object.fromEntries(Object.entries(state.tabs).filter(([, tab]) =>
    !isHostedAdoptedHerdrWorkspaceId(tab.ref.workspaceId)));
  const attention = state.attention && Object.fromEntries(Object.entries(state.attention).filter(([key]) =>
    !isHostedAdoptedHerdrWorkspaceId(key.split(":")[0] ?? "")));
  useTerminalAgentEvents.setState({ ...state, tabs, attention, herdrOwner: null }, true);
}

/**
 * Connect to the given computer's events stream, replacing any previous
 * connection. Returns a function that closes it and clears the state.
 */
export function wireTerminalAgentEvents(options: {
  baseUrl: string;
  runtimeSlot: string;
  scope?: {
    owner: string;
    current(): boolean;
    includeAdoptedHerdr: boolean;
    onUnavailable?(): void;
  };
  createSocket?: (url: string) => TerminalEventsSocket;
}): () => void {
  const scope = options.scope;
  const owner = scope?.owner ?? null;
  active?.stop(active.owner === owner && scope?.current() === true);
  const legacyUrl = buildTerminalEventsWsUrl(options.baseUrl, options.runtimeSlot);
  const url = scope?.includeAdoptedHerdr ? `${legacyUrl}${legacyUrl.includes("?") ? "&" : "?"}scopes=herdr&sidebar=herdr` : legacyUrl;
  // A browser WebSocket has every member the client uses; DOM handler
  // signatures are only narrower in their `this` and event types.
  const createSocket = options.createSocket ?? ((target: string) => new WebSocket(target) as unknown as TerminalEventsSocket);
  let current = true;
  const client = createTerminalEventsClient({
    url: () => scope?.current() === false ? null : url,
    createSocket,
    onState: (state) => {
      if (!current || scope?.current() === false) return;
      if (!state.connected && scope?.includeAdoptedHerdr && scope.onUnavailable) {
        // A scoped resnapshot may be waiting on Herdr. The host can hand off to
        // the ordinary stream before publishing a gap that also drops its facts.
        scope.onUnavailable();
        return;
      }
      useTerminalAgentEvents.setState({ ...state, herdrOwner: scope?.includeAdoptedHerdr ? owner : null }, true);
    },
  });
  const registration = {
    owner,
    stop(preserveOrdinary: boolean) {
      if (!current) return;
      current = false;
      client.stop();
      if (active === registration) {
        active = null;
        clearScope(preserveOrdinary);
      }
    },
  };
  active = registration;
  client.start();
  return () => registration.stop(false);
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
