import { create } from "zustand";
import {
  createTerminalEventsClient,
  EMPTY_TERMINAL_EVENTS_STATE,
  type TerminalEventsSocket,
  type TerminalEventsState,
} from "@matrix-os/ui/terminal-agents";
import { buildAuthenticatedWebSocketUrl } from "@/lib/websocket-auth";
import { getGatewayUrl, getGatewayWs } from "@/lib/gateway";

type TerminalEventsSelection = { generation: number; signal: AbortSignal; gatewayUrl?: string };

interface TerminalAgentEventsStore extends TerminalEventsState {
  /** HTTP origin and gateway prefix of the connected socket, without credentials or query. */
  connectedGatewayUrl: string | null;
  connectedBindingGeneration: number | null;
  /** Start the shared connection; returns a release function. */
  retain(selection?: TerminalEventsSelection | null): () => void;
}

let client: ReturnType<typeof createTerminalEventsClient> | null = null;
let holders = 0;
let generation = 0;
let configuredRoute: string | null = null;
let configuredSelection: TerminalEventsSelection | null = null;
let stopWatchingBinding: (() => void) | undefined;
const EVENTS_PATH = "/ws/terminal/events";
const DISCONNECTED = { ...EMPTY_TERMINAL_EVENTS_STATE, connectedGatewayUrl: null, connectedBindingGeneration: null, attention: undefined, team: undefined };

function gatewayFromSocket(value: string, suffix: RegExp): string {
  const url = new URL(value);
  if (url.protocol === "ws:") url.protocol = "http:";
  if (url.protocol === "wss:") url.protocol = "https:";
  return url.origin + url.pathname.replace(suffix, "").replace(/\/$/, "");
}

/**
 * One `/ws/terminal/events` connection per shell document, shared by every
 * surface that shows terminal status (Terminal sidebar, attention toasts).
 */
export const useTerminalAgentEvents = create<TerminalAgentEventsStore>((set) => ({
  ...DISCONNECTED,
  retain(selection) {
    holders += 1;
    const configuredGateway = getGatewayUrl();
    const configuredSocket = typeof window === "undefined" ? null : getGatewayWs();
    const binding = selection === undefined ? configuredSelection : selection;
    const route = JSON.stringify([configuredGateway, configuredSocket, binding?.gatewayUrl, binding?.generation]);
    if (client && (configuredRoute !== route || configuredSelection?.signal !== binding?.signal)) {
      generation += 1;
      stopWatchingBinding?.();
      stopWatchingBinding = undefined;
      client.stop();
      client = null;
      set(DISCONNECTED);
    }
    if (!client && configuredSocket && !binding?.signal.aborted && typeof WebSocket !== "undefined") {
      const currentGeneration = ++generation;
      configuredRoute = route;
      configuredSelection = binding;
      const expectedGateway = binding?.gatewayUrl ?? gatewayFromSocket(configuredSocket, /\/ws\/?$/);
      let socketGateway: string | null = null;
      const isCurrent = () => currentGeneration === generation && !binding?.signal.aborted
        && getGatewayUrl() === configuredGateway && getGatewayWs() === configuredSocket;
      client = createTerminalEventsClient({
        url: () => isCurrent()
          ? buildAuthenticatedWebSocketUrl(EVENTS_PATH, { cwd: "live", control: "requests", sidebar: "herdr", scopes: "herdr", rowAction: "live", launch: "repo-v1" }, { signal: binding?.signal, gatewayUrl: binding?.gatewayUrl, requireToken: !!binding?.gatewayUrl })
          : null,
        // A browser WebSocket has every member the client uses; DOM handler
        // signatures are only narrower in their `this` and event types.
        createSocket: (url) => {
          const target = new URL(url);
          const gateway = gatewayFromSocket(url, /\/ws\/terminal\/events$/);
          if (!isCurrent() || !target.pathname.endsWith(EVENTS_PATH) || gateway !== expectedGateway) {
            throw new Error("Terminal event route changed before connection");
          }
          const socket = new WebSocket(url);
          socketGateway = gateway;
          return socket as unknown as TerminalEventsSocket;
        },
        onState: (state) => {
          if (currentGeneration !== generation) return;
          if (!isCurrent()) {
            set(DISCONNECTED);
            return;
          }
          set({ ...state, connectedGatewayUrl: state.connected ? socketGateway : null,
            connectedBindingGeneration: state.connected ? binding?.generation ?? null : null, attention: state.attention, team: state.team });
        },
      });
      if (binding) {
        const onAbort = () => {
          if (currentGeneration !== generation) return;
          generation += 1;
          client?.stop();
          client = null;
          stopWatchingBinding = undefined;
          set(DISCONNECTED);
        };
        binding.signal.addEventListener("abort", onAbort, { once: true });
        stopWatchingBinding = () => binding.signal.removeEventListener("abort", onAbort);
      }
    }
    client?.start();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      holders -= 1;
      if (holders === 0) {
        generation += 1;
        stopWatchingBinding?.();
        stopWatchingBinding = undefined;
        client?.stop();
        client = null;
        configuredRoute = null;
        configuredSelection = null;
        set(DISCONNECTED);
      }
    };
  },
}));
