import { assertSecureTokenTransport, type GatewayClient } from "@/lib/gateway-client";
import { parseHostedGatewayUrl } from "@/lib/storage";

type NativeWebSocket = new (
  url: string, protocols: string[], options: { headers: Record<string, string> },
) => WebSocket;

/** Use the selected gateway's live credential and pin the upgrade to that computer. */
export async function openNotificationWebSocket(
  client: Pick<GatewayClient, "getAuthorizationHeader">, gatewayUrl: string, signal: AbortSignal,
): Promise<WebSocket | null> {
  if (signal.aborted) return null;
  assertSecureTokenTransport(gatewayUrl);
  const url = new URL(gatewayUrl);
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
  const route = parseHostedGatewayUrl(gatewayUrl);
  url.protocol = url.protocol === "https:" || url.protocol === "wss:" ? "wss:" : "ws:";
  // The platform's explicit WS route takes a slot path segment for a
  // non-primary computer. Avoid falling back to the account's active slot.
  const slot = route?.handle && route.runtimeSlot !== "primary" ? `/~runtime/${route.runtimeSlot}` : "";
  if (slot) url.searchParams.delete("runtime");
  url.pathname = `${url.pathname.replace(/\/+$/, "")}${slot}/ws/notifications`;
  const Socket = WebSocket as unknown as NativeWebSocket;
  return new Socket(url.toString(), [], { headers: { Authorization: authorization } });
}
