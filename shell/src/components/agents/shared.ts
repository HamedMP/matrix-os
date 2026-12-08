import { createAgentsClient, createSharedAgentsInbox } from "@matrix-os/ui/agents";
import { getGatewayUrl } from "@/lib/gateway";
import { buildAuthenticatedWebSocketUrl } from "@/lib/websocket-auth";
import { capturePostHogEvent } from "@/lib/posthog-client";

/** The Web surfaces' one Agents inbox (this computer only until WS-3's multi-computer store). */
export const webAgentsInbox = createSharedAgentsInbox(() => [{
  computerId: "this",
  name: "This computer",
  client: createAgentsClient({
    request: (path, init) => fetch(`${getGatewayUrl()}${path}`, { ...init, credentials: "include", signal: init.signal ?? AbortSignal.timeout(10_000) }),
    socketUrl: (path) => buildAuthenticatedWebSocketUrl(path),
  }),
}], { analytics: { surface: "web", capture: (event, properties) => capturePostHogEvent(event, properties) } });
