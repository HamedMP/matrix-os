import { APP_OS_SOCKET_PATH } from "@matrix-os/contracts/app-os";
import { GatewayClient } from "./gateway-client";

type NativeWebSocket = new (url: string, protocols: string[], options: { headers: Record<string, string> }) => WebSocket;

/** Connects one app document, authenticated as the built-in Terminal is. The URL and headers stay native. */
export async function openAppOsSocket(gatewayUrl: string, getToken: () => Promise<string | null>, app: string, installation: string, signal: AbortSignal): Promise<WebSocket> {
  const client = new GatewayClient(gatewayUrl, getToken);
  // A refused upgrade has no readable status, so wake a sleeping computer first.
  await client.waitForRuntimeAwake(signal);
  const [token, authorization] = await Promise.all([client.getWsToken(), client.getAuthorizationHeader()]);
  if (!token || !authorization || signal.aborted) throw new Error("App connection unavailable");
  // `wsUrl` carries the origin that accepts upgrades and the computer's routing query.
  const url = new URL(client.wsUrl);
  url.pathname = url.pathname.replace(/\/ws$/, APP_OS_SOCKET_PATH);
  url.searchParams.set("app", app);
  url.searchParams.set("installation", installation);
  url.searchParams.set("token", token);
  return new (WebSocket as unknown as NativeWebSocket)(url.toString(), [], { headers: { Authorization: authorization } });
}
