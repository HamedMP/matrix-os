import { createAgentsClient, createSharedAgentsInbox } from "@matrix-os/ui/agents";
import { buildGatewayUrl } from "../../lib/api";
import { useConnection } from "../../stores/connection";
import { trackDesktopEvent, type DesktopAnalyticsDetail } from "../../lib/desktop-analytics";

/** Same origin and runtime selection as the kernel `/ws` socket (see terminal-agent-events). */
function socketUrl(baseUrl: string, path: string, runtimeSlot: string): string {
  const url = `${baseUrl.replace(/\/+$/, "").replace(/^http/, "ws")}${path}`;
  if (runtimeSlot === "primary") return url;
  return `${url}${url.includes("?") ? "&" : "?"}runtime=${encodeURIComponent(runtimeSlot)}`;
}

function computersNow() {
  const { platformHost, runtimeSlot } = useConnection.getState();
  return [{
    computerId: runtimeSlot,
    name: "This computer",
    client: createAgentsClient({
      request: (path, init) => fetch(buildGatewayUrl(platformHost, path, runtimeSlot), { ...init, signal: init.signal ?? AbortSignal.timeout(10_000) }),
      socketUrl: (path) => socketUrl(platformHost, path, runtimeSlot),
    }),
  }];
}

/** Electron's one Agents inbox: rail dot, Agents tab and toasts read it. Rebuilt when the computer changes. */
export const desktopAgentsInbox = createSharedAgentsInbox(computersNow, {
  analytics: {
    surface: "electron_desktop",
    // The strict desktop schema drops anything else; latency is capped to its range.
    capture: (event, properties) => {
      const latency = typeof properties.latency_ms === "number" ? { latency_ms: Math.min(60_000, properties.latency_ms) } : {};
      trackDesktopEvent({ name: event, ...properties, ...latency } as DesktopAnalyticsDetail);
    },
  },
});

let scope = "";
useConnection.subscribe((state) => {
  const next = `${state.platformHost}|${state.runtimeSlot}|${state.authGeneration}`;
  if (next === scope) return;
  const first = scope === "";
  scope = next;
  if (!first) desktopAgentsInbox.reset(computersNow);
});
