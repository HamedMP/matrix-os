import { createAgentsClient, createSharedAgentsInbox } from "@matrix-os/ui/agents";
import { getGatewayUrl } from "@/lib/gateway";
import { buildAuthenticatedWebSocketUrl } from "@/lib/websocket-auth";

/** The Web surfaces' one Agents inbox (this computer only until WS-3's multi-computer store). */
export const webAgentsInbox = createSharedAgentsInbox(() => [{
  computerId: "this",
  name: "This computer",
  client: createAgentsClient({
    request: (path, init) => fetch(`${getGatewayUrl()}${path}`, { ...init, credentials: "include", signal: init.signal ?? AbortSignal.timeout(10_000) }),
    socketUrl: (path) => buildAuthenticatedWebSocketUrl(path),
  }),
}]);
