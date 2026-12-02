import { assertSecureTokenTransport, type GatewayClient } from "@/lib/gateway-client";
import { parseHostedGatewayUrl } from "@/lib/storage";

type NativeWebSocket = new (
  url: string, protocols: string[], options: { headers: Record<string, string> },
) => WebSocket;

/** Pin hosted requests to the selected slot, including a stopped primary. */
export function pinNotificationGatewayUrl(gatewayUrl: string): string {
  const route = parseHostedGatewayUrl(gatewayUrl);
  if (!route?.handle) return gatewayUrl;
  const url = new URL(route.url);
  // An unqualified hosted upgrade can fall through to a sibling slot.
  return `${url.origin}${url.pathname}/~runtime/${route.runtimeSlot}`;
}

/** Use the selected gateway's live credential and pin the upgrade to that computer. */
export async function openNotificationWebSocket(
  client: Pick<GatewayClient, "getAuthorizationHeader">, gatewayUrl: string, signal: AbortSignal,
): Promise<WebSocket | null> {
  if (signal.aborted) return null;
  assertSecureTokenTransport(gatewayUrl);
  const url = new URL(pinNotificationGatewayUrl(gatewayUrl));
  if (url.username || url.password || url.hash) return null;
  // The token provider has no cancellation API. End this attempt as soon as
  // its caller aborts, and keep a late credential from constructing a socket.
  let stopWaiting!: () => void;
  const aborted = new Promise<null>((resolve) => { stopWaiting = () => resolve(null); });
  signal.addEventListener("abort", stopWaiting, { once: true });
  let authorization: string | null | undefined;
  try {
    authorization = await Promise.race([client.getAuthorizationHeader(), aborted]);
  } finally {
    signal.removeEventListener("abort", stopWaiting);
  }
  if (signal.aborted || !authorization) return null;
  url.protocol = url.protocol === "https:" || url.protocol === "wss:" ? "wss:" : "ws:";
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/ws/notifications`;
  const Socket = WebSocket as unknown as NativeWebSocket;
  return new Socket(url.toString(), [], { headers: { Authorization: authorization } });
}
