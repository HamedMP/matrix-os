import { APP_OS_SOCKET_PATH } from "@matrix-os/contracts/app-os";
import { HOSTED_GATEWAY_URL } from "./hosted-origin";

/**
 * The socket address on the computer behind `gatewayUrl`. An upgrade without a
 * computer in its path goes to one of the owner's computers by slot alone, so a
 * hosted address always names the handle and the slot in the path.
 */
export function appOsSocketUrl(gatewayUrl: string, query: { app: string; installation: string; token: string }): string {
  const url = new URL(gatewayUrl.replace(/^http/, "ws"));
  let base = url.pathname.replace(/\/+$/, "");
  if (gatewayUrl.startsWith(`${HOSTED_GATEWAY_URL}/vm/`)) {
    base += `/~runtime/${encodeURIComponent(url.searchParams.get("runtime") ?? "primary")}`;
    url.searchParams.delete("runtime");
  }
  url.pathname = `${base}${APP_OS_SOCKET_PATH}`;
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  return url.toString();
}
