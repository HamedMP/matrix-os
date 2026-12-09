/**
 * A computer's `gatewayPath` from the platform is a path that may carry its own query:
 * the primary is "/vm/<handle>", a second computer is "/vm/<handle>?runtime=<slot>".
 * Appending "/api/..." to the string puts the API path inside the query
 * ("/vm/h?runtime=owned-1/api/chats"), which the door can't route. Join with this instead.
 */
const GATEWAY_PATH = /^\/vm\/[a-z0-9-]{1,64}$/;
const RUNTIME = /^[a-z0-9-]{1,64}$/;

/** True for the shapes the platform hands out; anything else is refused, not fetched. */
export function isGatewayPath(value: string): boolean {
  if (value === "") return true;
  const [path, query, ...extra] = value.split("?");
  if (extra.length || !path || !GATEWAY_PATH.test(path.replace(/\/+$/, ""))) return false;
  if (query === undefined) return true;
  const params = new URLSearchParams(query);
  const keys = [...params.keys()];
  return keys.length === 1 && keys[0] === "runtime" && RUNTIME.test(params.get("runtime") ?? "");
}

/**
 * gatewayPath + an API path (with or without its own query), as a same-origin URL path:
 *   joinGatewayPath("/vm/h?runtime=owned-1", "/api/chats?limit=100") -> "/vm/h/api/chats?limit=100&runtime=owned-1"
 */
export function joinGatewayPath(gatewayPath: string, apiPath: string): string {
  if (!isGatewayPath(gatewayPath)) throw new Error("computer has no usable gateway path");
  if (!apiPath.startsWith("/")) throw new Error("api path must start with /");
  const [basePath = "", baseQuery = ""] = gatewayPath.split("?");
  const [path = "", ownQuery = ""] = apiPath.split(/\?(.*)/s, 2);
  const params = new URLSearchParams(ownQuery);
  // The computer's routing key goes last and wins: a path can never re-route to another computer.
  for (const [key, value] of new URLSearchParams(baseQuery)) params.set(key, value);
  const query = params.toString();
  return `${basePath.replace(/\/+$/, "")}${path}${query ? `?${query}` : ""}`;
}
