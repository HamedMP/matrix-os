import { NO_SOCKETS, UNNAMED, UPGRADE, isRegistered, isSocket, servingPatterns, unresolvedMount, type Registrations } from "./gateway-routes.js";

/**
 * Each method of one client route. The value is the route itself, or the shapes
 * of the patterns that serve the method when another method has a more exact one.
 */
function servedMethods(route: string, registrations: Registrations, sockets: ReadonlySet<string>): Map<string, string[]> {
  const patterns = servingPatterns(route, registrations).filter(({ methods }) => methods.size > 0);
  const most = (some: typeof patterns) => some.map(({ exactness }) => exactness).sort().at(-1);
  const served = new Map([...new Set(patterns.flatMap(({ methods }) => [...methods]))].map((method): [string, string[]] => {
    const own = patterns.filter(({ methods }) => methods.has(method));
    const best = most(own);
    return [method, best === most(patterns) ? [route] : own.filter(({ exactness }) => exactness === best).map(({ shape }) => shape)];
  }));
  if (unresolvedMount(route, registrations) !== undefined) served.set(UNNAMED, [route]);
  if (served.has("GET")) served.delete("HEAD");
  served.delete(UPGRADE);
  if (isSocket(route, sockets)) {
    served.delete("GET");
    served.delete(UNNAMED);
    served.set(isRegistered(route, registrations, sockets) ? UPGRADE : UNNAMED, [route]);
  }
  return served.size > 0 ? served : new Map([[UNNAMED, [route]]]);
}

/**
 * The methods the gateway answers on one client route, sorted.
 *
 * Client code does not show its method reliably, so every method the gateway
 * registers for the path counts. `ANY` stands for methods the gateway does not
 * name: an answering `all()`, a computed method, an unresolved mount, or no
 * registration. It never stands for a named one. A WebSocket path has `WS`
 * when the gateway registers an upgrade for it.
 */
export function methodsOf(route: string, registrations: Registrations, sockets = NO_SOCKETS): string[] {
  return [...servedMethods(route, registrations, sockets).keys()].sort();
}

/**
 * Every `METHOD /path` that needs an entry, with the files that name the path.
 *
 * The most exact pattern is chosen per method, because Hono serves a method
 * from a less exact one when the exact one lacks it. So `/api/chats/search`
 * also has the DELETE of `/api/chats/:id`. That is the same operation as
 * `DELETE /api/chats/:p`: when clients use that route too, its entry covers
 * both. Otherwise nothing covers the method, and it needs an entry here.
 * Methods of the route's most exact pattern always need their own entry, so a
 * word such as `browser-lab` can get a stricter answer than its parameter.
 */
export function clientOperations(routes: ReadonlyMap<string, string[]>, registrations: Registrations, sockets = NO_SOCKETS): Map<string, string[]> {
  return new Map([...routes].flatMap(([route, files]) => {
    const served = servedMethods(route, registrations, sockets);
    const inherits = (method: string) => served.get(method)!.every((shape) => shape !== route && routes.has(shape));
    return [...served.keys()].sort().filter((method) => !inherits(method)).map((method): [string, string[]] => [`${method} ${route}`, files]);
  }));
}
