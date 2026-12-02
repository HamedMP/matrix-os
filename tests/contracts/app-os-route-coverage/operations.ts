import { UNNAMED, isSocket, servingPatterns, unresolvedMount, type Registrations } from "./gateway-routes.js";

/**
 * The methods apps need an answer for on one client route, sorted.
 *
 * Client code does not show its method reliably, so every method the gateway
 * registers for the path counts. `ANY` stands for methods the gateway does not
 * name: an answering `all()`, a computed method, an unresolved mount, or no
 * registration. It never stands for a named one. A WebSocket path has `WS`.
 */
export function methodsOf(route: string, registrations: Registrations): string[] {
  const patterns = servingPatterns(route, registrations);
  const methods = new Set<string>();
  if (patterns.some(({ methods: own }) => own.has(UNNAMED)) || unresolvedMount(route, registrations) !== undefined) methods.add(UNNAMED);
  // A less exact pattern is another operation: `DELETE /api/chats/:id` does not delete `/api/chats/search`.
  const named = patterns.filter(({ methods: own }) => [...own].some((method) => method !== UNNAMED));
  const best = named.map(({ exactness }) => exactness).sort().at(-1);
  for (const { methods: own, exactness } of named) if (exactness === best) own.forEach((method) => methods.add(method));
  if (methods.has("GET")) methods.delete("HEAD");
  if (isSocket(route)) {
    methods.delete("GET");
    methods.delete(UNNAMED);
    methods.add("WS");
  }
  return methods.size > 0 ? [...methods].sort() : [UNNAMED];
}

/** Every `METHOD /path` behind the client routes, with the files that name the path. */
export function clientOperations(routes: ReadonlyMap<string, string[]>, registrations: Registrations): Map<string, string[]> {
  return new Map([...routes].flatMap(([route, files]) =>
    methodsOf(route, registrations).map((method): [string, string[]] => [`${method} ${route}`, files])));
}
