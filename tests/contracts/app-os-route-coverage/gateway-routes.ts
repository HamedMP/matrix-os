import ts from "typescript";
import { CONTRACTS, listSources, parse } from "./collect.js";
import { HOLE, evaluate } from "./evaluate.js";
import { loadModules, type Modules } from "./modules.js";
import { routerFinder, type Routers } from "./routers.js";

export interface Registrations {
  /** Full path patterns the gateway registers. */
  paths: ReadonlySet<string>;
  /** Mounts whose router could not be resolved. What they serve is unknown. */
  unresolvedMounts: ReadonlySet<string>;
}

const GATEWAY = "packages/gateway/src";
const METHODS = new Set(["get", "post", "put", "patch", "delete", "all"]);
const HTTP_METHOD = /^[A-Z]+$/;

function texts(node: ts.Expression, modules: Modules): string[] {
  return ts.isArrayLiteralExpression(node) ? node.elements.flatMap((element) => texts(element, modules)) : evaluate(node, modules);
}

/** The paths of `app.get(path, handler)` or `app.on(method, path, handler)`, each also as a list. */
function registeredPaths(call: ts.CallExpression, method: string, modules: Modules): string[] {
  const [first, second] = call.arguments;
  if (!first || !second) return [];
  const listensToMethods = method === "on" && call.arguments.length > 2 && texts(first, modules).every((text) => HTTP_METHOD.test(text));
  if (!listensToMethods && !METHODS.has(method)) return [];
  return texts(listensToMethods ? second : first, modules).filter((text) => text.startsWith("/")).map((text) => text.replaceAll(HOLE, ":p"));
}

interface Mount { path: string; parent: Routers }

/**
 * Reads the Hono route calls of the gateway and joins each path with the mounts
 * of the router that registers it. A router that is mounted nowhere, or is not
 * resolved, keeps its paths as written. A relative one then matches no client
 * route, because those start with `/api`, `/ws` or another gateway root.
 */
export async function collectGatewayRegistrations(root: string): Promise<Registrations> {
  const files = (await Promise.all([CONTRACTS, GATEWAY].map((tree) => listSources(root, tree)))).flat().sort();
  const sources = await Promise.all(files.map((path) => parse(root, path)));
  const modules = await loadModules(root, sources);
  const gateway = sources.filter(({ fileName }) => fileName.startsWith(`${GATEWAY}/`));
  const findRouters = routerFinder(gateway, modules);
  const registered: Array<{ path: string; router: Routers }> = [];
  const mounts = new Map<ts.NewExpression, Mount[]>();
  const unresolved: Mount[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const { name: { text: method }, expression: receiver } = node.expression;
      const [target, router] = node.arguments;
      if (method === "route" && target && router) {
        const child = findRouters(router);
        for (const text of evaluate(target, modules).filter((value) => value.startsWith("/"))) {
          const mount: Mount = { path: text === "/" ? "" : text.replaceAll(HOLE, ":p"), parent: findRouters(receiver) };
          for (const created of child.created) mounts.set(created, [...(mounts.get(created) ?? []), mount]);
          if (!child.resolved) unresolved.push(mount);
        }
      }
      for (const path of registeredPaths(node, method, modules)) registered.push({ path, router: findRouters(receiver) });
    }
    ts.forEachChild(node, visit);
  };
  gateway.forEach(visit);

  const prefixes = (router: Routers, seen: ReadonlySet<ts.Node> = new Set()): string[] => {
    if (router.created.size === 0) return [""];
    return [...router.created].filter((created) => !seen.has(created)).flatMap((created) => {
      const own = mounts.get(created);
      return own ? own.flatMap(({ path, parent }) => prefixes(parent, new Set([...seen, created])).map((prefix) => prefix + path)) : [""];
    });
  };
  return {
    paths: new Set(registered.flatMap(({ path, router }) => prefixes(router).map((prefix) => prefix + path))),
    unresolvedMounts: new Set(unresolved.flatMap(({ path, parent }) => prefixes(parent).map((prefix) => prefix + path))),
  };
}

/** Whether a registered pattern can serve a route. `:p` in the route can be any segment. */
function serves(pattern: string, route: string): boolean {
  const expected = pattern.replace(/\/$/, "").split("/").slice(1);
  const actual = route.split("/").slice(1);
  for (const [index, segment] of expected.entries()) {
    // The first two segments name the route, so `/api/:id` is not evidence for `/api/journey`.
    if (index < 2 && index < actual.length && segment !== actual[index]) return false;
    if (segment === "*") return true;
    if (index >= actual.length) return false;
    if (segment !== actual[index] && !segment.startsWith(":") && actual[index] !== ":p") return false;
  }
  return expected.length === actual.length;
}

export function isRegistered(route: string, { paths }: Registrations): boolean {
  return [...paths].some((pattern) => serves(pattern, route));
}

/** Whether a pattern has this exact shape: `:p` only where the pattern has a parameter, and no wildcard. */
export function isNamedByGateway(route: string, { paths }: Registrations): boolean {
  const shape = (pattern: string) => pattern.replace(/\/$/, "").split("/").map((segment) => segment.startsWith(":") ? ":p" : segment).join("/");
  return [...paths].some((pattern) => shape(pattern) === route);
}

/** The unresolved mount that may serve a route, if any. */
export function unresolvedMount(route: string, { unresolvedMounts }: Registrations): string | undefined {
  return [...unresolvedMounts].find((mount) => route === mount || route.startsWith(`${mount}/`));
}
