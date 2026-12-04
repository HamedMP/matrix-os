import { z } from "zod/v4";
import { appOsSocketUrl } from "./app-os-socket-url";
import { untilAborted } from "./bounded-json-reply";
import { GatewayClient } from "./gateway-client";
import { buildGatewayRequestUrl, fetchAuthenticatedJson } from "./requests/http";

type NativeWebSocket = new (url: string, protocols: string[], options: { headers: Record<string, string> }) => WebSocket;

const UNAVAILABLE = "App connection unavailable";
const SocketTokenSchema = z.object({ token: z.string().min(1) });

/**
 * Connects one app document, authenticated as the built-in Terminal is. The URL
 * and headers stay native. The signal ends every step of the dial.
 */
export async function openAppOsSocket(gatewayUrl: string, getToken: () => Promise<string | null>, app: string, installation: string, signal: AbortSignal): Promise<WebSocket> {
  const client = new GatewayClient(gatewayUrl, getToken);
  const step = async <T>(work: () => Promise<T>): Promise<T> => {
    if (signal.aborted) throw new Error(UNAVAILABLE);
    try { return await untilAborted(work(), signal); }
    catch (error: unknown) {
      if (signal.aborted) throw new Error(UNAVAILABLE);
      throw error;
    }
  };
  // A refused upgrade has no readable status, so wake a sleeping computer first.
  await step(() => client.waitForRuntimeAwake(signal));
  const { token } = await step(() => fetchAuthenticatedJson({
    url: buildGatewayRequestUrl(gatewayUrl, "/api/auth/ws-token"), token: getToken, schema: SocketTokenSchema, errorMessage: UNAVAILABLE, signal,
  }));
  const authorization = await step(() => client.getAuthorizationHeader());
  if (!authorization || signal.aborted) throw new Error(UNAVAILABLE);
  return new (WebSocket as unknown as NativeWebSocket)(appOsSocketUrl(gatewayUrl, { app, installation, token }), [], { headers: { Authorization: authorization } });
}
