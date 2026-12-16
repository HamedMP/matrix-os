/**
 * A gateway route's URL. `gatewayUrl` is the gateway origin, optionally with
 * a query that every request keeps (Electron Desktop's `?runtime=` computer
 * selector), so `gatewayHref("https://g?runtime=r", "/api/x?y=1")` is
 * `https://g/api/x?y=1&runtime=r`.
 */
export function gatewayHref(gatewayUrl: string, path: string): string {
  const at = gatewayUrl.indexOf("?");
  if (at < 0) return `${gatewayUrl}${path}`;
  const keep = gatewayUrl.slice(at + 1);
  const target = `${gatewayUrl.slice(0, at)}${path}`;
  if (!keep) return target;
  return `${target}${target.includes("?") ? "&" : "?"}${keep}`;
}
