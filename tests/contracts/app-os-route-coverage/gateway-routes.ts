import { mergePath } from "hono/utils/url";
import ts from "typescript";
import { CONTRACTS, listSources, parse } from "./collect.js";
import { HOLE, evaluate } from "./evaluate.js";
import { passesOn, refuses, upgrades } from "./handlers.js";
import { loadModules, type Modules } from "./modules.js";
import { routerFinder, type Routers } from "./routers.js";

export interface Registrations {
  /**
   * Full path patterns the gateway registers, with their methods, and `WS` for a
   * WebSocket upgrade. Empty when nothing there answers: middleware and refusals.
   */
  paths: ReadonlyMap<string, ReadonlySet<string>>;
  /** Mounts and routes whose router could not be resolved. What is served there is unknown. */
  unresolvedMounts: ReadonlySet<string>;
}

const GATEWAY = "packages/gateway/src";
/** The file whose `serve({ fetch: app.fetch })` starts the gateway. Other servers in the package are private to it. */
const SERVER = `${GATEWAY}/server.ts`;
/** Stands for methods that are not named: `all()`, or a method only known at run time. */
export const UNNAMED = "ANY";
/** Stands for a WebSocket upgrade. */
export const UPGRADE = "WS";
const METHODS = new Set(["get", "post", "put", "patch", "delete", "options", "all"]);
const HTTP_METHOD = /^[A-Z]+$/;

function texts(node: ts.Expression, modules: Modules): string[] {
  return ts.isArrayLiteralExpression(node) ? node.elements.flatMap((element) => texts(element, modules)) : evaluate(node, modules);
}

interface Registered { paths: string[]; methods: string[]; receiver: ts.Expression }

/** `app.get(path, handler)`, `app[method](path, handler)` or `app.on(method, path, handler)`, whose method and path can be lists. */
function registration(call: ts.CallExpression, modules: Modules): Registered | null {
  const { expression: callee, arguments: args } = call;
  const computed = ts.isElementAccessExpression(callee);
  if ((!computed && !ts.isPropertyAccessExpression(callee)) || args.length < 2) return null;
  const name = computed ? UNNAMED : callee.name.text;
  let methods = [computed || name === "all" ? UNNAMED : name.toUpperCase()];
  let path = args[0]!;
  if (name === "on") {
    methods = texts(path, modules).map((text) => text.includes(HOLE) ? UNNAMED : text);
    if (args.length < 3 || !methods.every((text) => HTTP_METHOD.test(text))) return null;
    path = args[1]!;
  } else if (!computed && !METHODS.has(name)) return null;
  const paths = texts(path, modules).filter((text) => /^[/*]/.test(text)).map((text) => text.replace(/^\*/, "/*").replaceAll(HOLE, ":p")
    // A closing `:rest{.+}` takes one segment or more. `*` alone would also take none.
    .replace(/:\w+\{\.\+\}$/, ":p/*"));
  if (args.slice(1).some((arg) => upgrades(arg, modules))) return { paths, methods: [...methods, UPGRADE], receiver: callee.expression };
  const handler = args.at(-1)!;
  const silent = name === "on" ? passesOn(handler, modules) : name === "all" && refuses(handler, modules);
  return { paths, methods: silent ? [] : methods, receiver: callee.expression };
}

interface Mount { path: string; parent: Routers }

/** The router in `serve({ fetch: router.fetch })`. */
function servedRouter(node: ts.Node): ts.Expression | null {
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || node.expression.text !== "serve") return null;
  const options = node.arguments[0];
  const fetch = options && ts.isObjectLiteralExpression(options) ? options.properties.find((member) => member.name?.getText() === "fetch") : undefined;
  return fetch && ts.isPropertyAssignment(fetch) && ts.isPropertyAccessExpression(fetch.initializer) ? fetch.initializer.expression : null;
}

/**
 * Reads the Hono route calls of the gateway and joins each path, as Hono does,
 * with the mounts from its own router up to the served one. A router without
 * such a chain serves nothing. A router that cannot be followed is reported.
 */
export async function collectGatewayRegistrations(root: string): Promise<Registrations> {
  const files = (await Promise.all([CONTRACTS, GATEWAY].map((tree) => listSources(root, tree)))).flat().sort();
  const sources = await Promise.all(files.map((path) => parse(root, path)));
  const modules = await loadModules(root, sources);
  const gateway = sources.filter(({ fileName }) => fileName.startsWith(`${GATEWAY}/`));
  const findRouters = routerFinder(gateway, modules);
  const registered: Array<{ path: string; methods: string[]; router: Routers }> = [];
  const mounts = new Map<ts.NewExpression, Mount[]>();
  const unresolved: Mount[] = [];
  const roots = new Set<ts.NewExpression>();
  const visit = (node: ts.Node): void => {
    const served = node.getSourceFile().fileName === SERVER ? servedRouter(node) : null;
    if (served) for (const created of findRouters(served).created) roots.add(created);
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const { name: { text: method }, expression: receiver } = node.expression;
      const [target, router] = node.arguments;
      if (method === "route" && target && router) {
        const child = findRouters(router);
        for (const text of evaluate(target, modules).filter((value) => value.startsWith("/"))) {
          const mount: Mount = { path: text.replaceAll(HOLE, ":p"), parent: findRouters(receiver) };
          for (const created of child.created) mounts.set(created, [...(mounts.get(created) ?? []), mount]);
          if (!child.resolved) unresolved.push(mount);
        }
      }
    }
    const found = ts.isCallExpression(node) ? registration(node, modules) : null;
    for (const path of found?.paths ?? []) registered.push({ path, methods: found!.methods, router: findRouters(found!.receiver) });
    ts.forEachChild(node, visit);
  };
  gateway.forEach(visit);

  /** The full paths of a path on a router, one for each chain of mounts up to the served router. */
  const served = (path: string, router: Routers, seen: ReadonlySet<ts.Node> = new Set()): string[] =>
    [...router.created].filter((created) => !seen.has(created)).flatMap((created) => [
      ...(roots.has(created) ? [mergePath("/", path)] : []),
      ...(mounts.get(created) ?? []).flatMap((mount) => served(mergePath(mount.path, path), mount.parent, new Set([...seen, created]))),
    ]);
  const paths = new Map<string, Set<string>>();
  for (const { path, methods, router } of registered) {
    for (const full of served(path, router)) paths.set(full, new Set([...(paths.get(full) ?? []), ...methods]));
  }
  const lost = [...registered.map(({ path, router }): Mount => ({ path, parent: router })), ...[...mounts.values()].flat()].filter(({ parent }) => !parent.resolved);
  return { paths, unresolvedMounts: new Set([...unresolved.flatMap(({ path, parent }) => served(path, parent)), ...lost.map(({ path }) => path)]) };
}

/** The tree of a client route that stands for every file under it, such as `/files/:p`. */
const FILE_TREE = /^\/(?:files|icons|system-icons|modules|apps)(?=\/:p$)/;

/** Whether a registered pattern can serve a route. `:p` in the route can be any segment. A closing slash is an empty segment, which nothing but itself matches. */
function serves(pattern: string, route: string): boolean {
  const tree = FILE_TREE.exec(route)?.[0];
  if (tree !== undefined) return pattern.startsWith(`${tree}/:`) || pattern.startsWith(`${tree}/*`);
  const expected = pattern.split("/").slice(1);
  const actual = route.split("/").slice(1);
  for (const [index, segment] of expected.entries()) {
    // The first two segments name the route, so `/api/:id` is not evidence for `/api/journey`.
    if (index < 2 && index < actual.length && segment !== actual[index]) return false;
    if (segment === "*") return true;
    if (index >= actual.length) return false;
    if (segment !== actual[index] && (segment === "" || actual[index] === "")) return false;
    if (segment !== actual[index] && !segment.startsWith(":") && actual[index] !== ":p") return false;
  }
  return expected.length === actual.length;
}

export const NO_SOCKETS: ReadonlySet<string> = new Set();

/** Whether a route needs an upgrade: a client opens it as a WebSocket, or its path is for sockets only. Clients hand `websockify` to the Browser Lab viewer page, which opens it. */
export const isSocket = (route: string, sockets: ReadonlySet<string>): boolean => sockets.has(route) || /^\/ws(?:\/|$)|\/websockify$/.test(route);

/** Whether the gateway answers a route: with any method, or with an upgrade when it is a socket. Refusals do not count. */
export function isRegistered(route: string, { paths }: Registrations, sockets = NO_SOCKETS): boolean {
  return [...paths].some(([pattern, methods]) => (isSocket(route, sockets) ? methods.has(UPGRADE) : methods.size > 0) && serves(pattern, route));
}

/** Per segment 2 for the same word or a parameter for `:p`, 1 for the other kind, and 0 for a wildcard. Compares as text. */
function exactnessOf(pattern: string, route: string): string {
  const expected = pattern.split("/");
  return route.split("/").map((segment, index) => {
    const own = expected[index];
    if (own === undefined || own === "*") return "0";
    return own === segment || (segment === ":p" && own.startsWith(":")) ? "2" : "1";
  }).join("");
}

/** A pattern as a client route: `:p` for each parameter. */
const shapeOf = (pattern: string): string => pattern.split("/").map((segment) => segment.startsWith(":") ? ":p" : segment).join("/");

export function servingPatterns(route: string, { paths }: Registrations): Array<{ shape: string; methods: ReadonlySet<string>; exactness: string }> {
  return [...paths].filter(([pattern]) => serves(pattern, route))
    .map(([pattern, methods]) => ({ shape: shapeOf(pattern), methods, exactness: exactnessOf(pattern, route) }));
}

/** Whether a pattern has this exact shape: `:p` only where the pattern has a parameter, and no wildcard. */
export function isNamedByGateway(route: string, { paths }: Registrations): boolean {
  return [...paths.keys()].some((pattern) => shapeOf(pattern) === route);
}

/** The unresolved mount or route that may serve a route, if any. */
export function unresolvedMount(route: string, { unresolvedMounts }: Registrations): string | undefined {
  return [...unresolvedMounts].find((mount) => mount === "/" || serves(mergePath(mount, "/*"), route));
}
