/**
 * A computer's `gatewayPath` from the platform is a path that may carry its own query:
 * the primary is "/vm/<handle>", a second computer is "/vm/<handle>?runtime=<slot>".
 * Appending "/api/..." to the string puts the API path inside the query
 * ("/vm/h?runtime=owned-1/api/chats"), which the door can't route. Join with this instead.
 */
import type { MatrixClient } from "@matrix-os/client";

const GATEWAY_PATH = /^\/vm\/[a-z0-9-]{1,64}$/;
const MAX_BASES = 32;
const bases = new Map<string, Promise<string>>();

/** The platform gave this computer no usable gateway path (it isn't reachable through the door yet). */
export class NoGatewayPathError extends Error {
  constructor() {
    super("computer has no gateway path");
    this.name = "NoGatewayPathError";
  }
}

/**
 * Where a computer's gateway answers, relative to this origin: "" for the primary, else its `gatewayPath`
 * ("/vm/<handle>" or "/vm/<handle>?runtime=<slot>"; build every URL with joinGatewayPath). One lookup per
 * computer for the whole app, at most 32 kept (oldest dropped); a failed lookup is forgotten so the next
 * call asks again.
 */
export function gatewayBase(client: Pick<MatrixClient, "computers">, slot: string): Promise<string> {
  if (slot === "primary") return Promise.resolve("");
  const cached = bases.get(slot);
  if (cached) return cached;
  const base = client.computers.get(slot).then((item) => {
    const path = (item as { gatewayPath?: string | null }).gatewayPath ?? "";
    if (!path || !isGatewayPath(path)) throw new NoGatewayPathError();
    return path;
  });
  base.catch((error: unknown) => {
    if (bases.get(slot) === base) bases.delete(slot);
    console.warn("[studio] computer address unavailable", slot, error instanceof Error ? error.name : typeof error);
  });
  if (bases.size >= MAX_BASES) bases.delete(bases.keys().next().value!);
  bases.set(slot, base);
  return base;
}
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
