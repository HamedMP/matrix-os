import { create } from "zustand";
import {
  createTerminalEventsClient,
  EMPTY_TERMINAL_EVENTS_STATE,
  type TerminalEventsSocket,
  type TerminalEventsState,
} from "@matrix-os/ui/terminal-agents";
import { buildAuthenticatedWebSocketUrl } from "@/lib/websocket-auth";
import { getGatewayUrl, getGatewayWs } from "@/lib/gateway";

interface TerminalAgentEventsStore extends TerminalEventsState {
  /** HTTP origin and gateway prefix of the connected socket, without credentials or query. */
  connectedGatewayUrl: string | null;
  /** Start the shared connection; returns a release function. */
  retain(): () => void;
}

let client: ReturnType<typeof createTerminalEventsClient> | null = null;
let holders = 0;
let generation = 0;
let configuredRoute: string | null = null;
const EVENTS_PATH = "/ws/terminal/events";

function gatewayFromSocket(value: string, suffix: RegExp): string {
  const url = new URL(value);
  url.protocol = url.protocol === "wss:" ? "https:" : "http:";
  return url.origin + url.pathname.replace(suffix, "").replace(/\/$/, "");
}

/**
 * One `/ws/terminal/events` connection per shell document, shared by every
 * surface that shows terminal status (Terminal sidebar, attention toasts).
 */
export const useTerminalAgentEvents = create<TerminalAgentEventsStore>((set) => ({
  ...EMPTY_TERMINAL_EVENTS_STATE,
  connectedGatewayUrl: null,
  retain() {
    holders += 1;
    const configuredGateway = getGatewayUrl();
    const configuredSocket = typeof window === "undefined" ? null : getGatewayWs();
    const route = JSON.stringify([configuredGateway, configuredSocket]);
    if (client && configuredRoute !== route) {
      generation += 1;
      client.stop();
      client = null;
      set({ ...EMPTY_TERMINAL_EVENTS_STATE, connectedGatewayUrl: null, attention: undefined, team: undefined });
    }
    if (!client && configuredSocket && typeof WebSocket !== "undefined") {
      const currentGeneration = ++generation;
      configuredRoute = route;
      const expectedGateway = gatewayFromSocket(configuredSocket, /\/ws\/?$/);
      let socketGateway: string | null = null;
      const isCurrent = () => currentGeneration === generation && getGatewayUrl() === configuredGateway && getGatewayWs() === configuredSocket;
      client = createTerminalEventsClient({
        url: () => isCurrent() ? buildAuthenticatedWebSocketUrl(EVENTS_PATH, { cwd: "live", control: "requests", sidebar: "herdr", scopes: "herdr" }) : null,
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
            set({ ...EMPTY_TERMINAL_EVENTS_STATE, connectedGatewayUrl: null, attention: undefined, team: undefined });
            return;
          }
          set({ ...state, connectedGatewayUrl: state.connected ? socketGateway : null, attention: state.attention, team: state.team });
        },
      });
    }
    client?.start();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      holders -= 1;
      if (holders === 0) {
        generation += 1;
        client?.stop();
        client = null;
        configuredRoute = null;
        set({ ...EMPTY_TERMINAL_EVENTS_STATE, connectedGatewayUrl: null, attention: undefined, team: undefined });
      }
    };
  },
}));
