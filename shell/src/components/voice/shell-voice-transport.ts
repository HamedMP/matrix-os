import { createFetchVoiceTransport, type VoiceTransport } from "@matrix-os/ui/voice";
import { getGatewayUrl } from "@/lib/gateway";
import { buildAuthenticatedWebSocketUrl } from "@/lib/websocket-auth";

// swarm-stub: `client.voice` from WS-2. Same-origin gateway fetches; the socket URL
// carries the browser query token the gateway accepts on `/ws/voice/session`.
export function createShellVoiceTransport(): VoiceTransport {
  return createFetchVoiceTransport({
    baseUrl: getGatewayUrl(),
    socketUrl: (wsPath, ticket) => buildAuthenticatedWebSocketUrl(wsPath, { ticket }),
  });
}
