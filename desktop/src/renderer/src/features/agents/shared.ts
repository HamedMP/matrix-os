import type { Computer } from "@matrix-os/client";
import { createAgentsClient, createSharedAgentsInbox, type AgentsInboxComputer } from "@matrix-os/ui/agents";
import { createInventoryAgentsSource, listInventory } from "@matrix-os/ui/studio";
import { readDesktopChatNavigation } from "../../lib/canonical-chat-client";
import { buildGatewayUrl } from "../../lib/api";
import { desktopAgentsSocketFor, matrixClientFor } from "../../lib/matrix-client";
import { useConnection } from "../../stores/connection";
import { trackDesktopEvent, type DesktopAnalyticsDetail } from "../../lib/desktop-analytics";

/** Same origin and runtime selection as the kernel `/ws` socket (see terminal-agent-events). */
function socketUrl(baseUrl: string, path: string, runtimeSlot: string): string {
  const url = `${baseUrl.replace(/\/+$/, "").replace(/^http/, "ws")}${path}`;
  if (runtimeSlot === "primary") return url;
  return `${url}${url.includes("?") ? "&" : "?"}runtime=${encodeURIComponent(runtimeSlot)}`;
}

function gatewayRequest(platformHost: string, runtimeSlot: string) {
  return (path: string, init: RequestInit) => fetch(buildGatewayUrl(platformHost, path, runtimeSlot), { ...init, signal: init.signal ?? AbortSignal.timeout(10_000) });
}

/** The selected computer only: served until the inventory arrives, and kept if it cannot be read. */
function currentComputer(): AgentsInboxComputer[] {
  const { platformHost, runtimeSlot, api } = useConnection.getState();
  return [{
    computerId: runtimeSlot,
    name: "This computer",
    client: createAgentsClient({
      chatNavigation: api ? signal => readDesktopChatNavigation(api.forRuntime(runtimeSlot), signal) : undefined,
      request: gatewayRequest(platformHost, runtimeSlot),
      socketUrl: (path) => socketUrl(platformHost, path, runtimeSlot),
    }),
  }];
}

/** Electron's one Agents inbox: rail dot, Agents tab and toasts read it. */
export const desktopAgentsInbox = createSharedAgentsInbox(currentComputer, {
  analytics: {
    surface: "electron_desktop",
    // The strict desktop schema drops anything else; latency is capped to its range.
    capture: (event, properties) => {
      const latency = typeof properties.latency_ms === "number" ? { latency_ms: Math.min(60_000, properties.latency_ms) } : {};
      trackDesktopEvent({ name: event, ...properties, ...latency } as DesktopAnalyticsDetail);
    },
  },
});

/**
 * D63: one inbox computer per authorized inventory row. Each row reads, retries and launches through
 * `matrixClientFor(api.forRuntime(slot))` and streams through WS-2's row-bound socket, for the lifetime of the
 * signed-in owner; an owner change aborts them and lists again.
 */
export const desktopAgentsSource = createInventoryAgentsSource<Computer>(desktopAgentsInbox, {
  fallback: currentComputer,
  list: (signal) => {
    const { api } = useConnection.getState();
    if (!api) return Promise.resolve([]);
    return listInventory((input, options) => matrixClientFor(api).computers.list(input, options), signal);
  },
  bind: (row, signal) => {
    const { platformHost, api } = useConnection.getState();
    return {
      computerId: row.runtimeSlot,
      name: row.label,
      client: createAgentsClient(
        {
          request: gatewayRequest(platformHost, row.runtimeSlot), socketUrl: desktopAgentsSocketFor(platformHost, row, signal),
          chatNavigation: api ? callSignal => readDesktopChatNavigation(api.forRuntime(row.runtimeSlot), AbortSignal.any([signal, callSignal])) : undefined,
        },
        api ? matrixClientFor(api.forRuntime(row.runtimeSlot)) : undefined,
      ),
    };
  },
});

// The owner (platform, account, credential generation) and its API client scope the inventory.
let scope: string | null = null;
let scopedApi: unknown = null;
function onConnection(state: ReturnType<typeof useConnection.getState>): void {
  const next = `${state.status}|${state.platformHost}|${state.userId}|${state.authGeneration}`;
  if (next === scope && state.api === scopedApi) return;
  scope = next;
  scopedApi = state.api;
  if (state.status === "signed-in" && state.api) desktopAgentsSource.refresh();
  else desktopAgentsSource.stop();
}
useConnection.subscribe(onConnection);
onConnection(useConnection.getState());
