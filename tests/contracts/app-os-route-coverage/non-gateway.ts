import ts from "typescript";
import { CONTRACTS, listSources, parse } from "./collect.js";
import { HOLE, addExports, evaluate, type Exports } from "./evaluate.js";

const group = (reason: string, paths: string[]): Array<[string, string]> => paths.map((path) => [path, reason]);

/**
 * Paths clients name that the gateway does not serve, so they need no
 * classification. A path both the gateway and the platform serve, such as
 * `/api/integrations`, does not belong here: classify it.
 */
export const NON_GATEWAY_PATHS: Readonly<Record<string, string>> = Object.fromEntries([
  ...group("auth.openai.com: the desktop checks this address before opening it", ["/api/accounts/authorize"]),
  ...group("Platform: account deletion and export", [
    "/api/account/apple-token",
    "/api/account/delete",
    "/api/account/delete/cancel",
    "/api/account/delete/export",
    "/api/account/delete/export/platform",
  ]),
  ...group("Platform: sign-in and session tokens", [
    "/api/auth/app-session",
    "/api/auth/device/code",
    "/api/auth/device/token",
    "/api/auth/ws-token",
    "/api/support/identity",
  ]),
  ...group("Platform: computers, provisioning and previews", [
    "/api/auth/computers",
    "/api/auth/provision-runtime",
    "/api/auth/runtime-selection",
    "/api/journey",
    "/api/journey/retry-provision",
    "/api/preview-pairs/launch/verify",
  ]),
  ...group("Platform: organizations and their MCP servers", [
    "/api/organizations",
    "/api/organizations/:p",
    "/api/organizations/:p/invitations",
    "/api/organizations/:p/invitations/:p",
    "/api/organizations/:p/invitations/:p/resend",
    "/api/organizations/:p/logo",
    "/api/organizations/:p/members",
    "/api/organizations/:p/members/:p",
    "/api/orgs/:p/mcp",
    "/api/orgs/:p/mcp/connections",
    "/api/orgs/:p/mcp/members/:p/blocks/:p",
    "/api/orgs/:p/mcp/servers/:p",
    "/api/orgs/:p/mcp/usage",
  ]),
  ...group("Platform: Slack and WhatsApp connections", [
    "/api/slack/oauth/callback",
    "/api/whatsapp/settings",
  ]),
]);

export function onlyGatewayRoutes(routes: ReadonlyMap<string, string[]>): Map<string, string[]> {
  return new Map([...routes].filter(([route]) => !Object.hasOwn(NON_GATEWAY_PATHS, route)));
}

/** Full path patterns the gateway registers. */
export type Registrations = ReadonlySet<string>;

const GATEWAY = "packages/gateway/src";
const METHODS = new Set(["get", "post", "put", "patch", "delete", "all"]);

/** The file of the router in `app.route(mount, createRoutes(...))`, when the call names an exported function. */
function routerFile(node: ts.Node, exports: Exports): string | undefined {
  const target = ts.isCallExpression(node) && ts.isIdentifier(node.expression) ? exports.get(node.expression.text) : undefined;
  return target?.getSourceFile().fileName ?? ts.forEachChild(node, (child) => routerFile(child, exports));
}

/**
 * Paths in Hono route calls such as `app.get(path, handler)`, joined with the
 * mounts of their file. When no mount names the file, every mount is tried.
 * That can claim too much, which only asks for a classification.
 */
export async function collectGatewayRegistrations(root: string): Promise<Registrations> {
  const files = (await Promise.all([CONTRACTS, GATEWAY].map((tree) => listSources(root, tree)))).flat().sort();
  const sources = await Promise.all(files.map((path) => parse(root, path)));
  const exports: Exports = new Map();
  for (const source of sources) addExports(source, exports);
  const paths: Array<{ path: string; file: string }> = [];
  const mounts: Array<{ mount: string; file: string | undefined }> = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.arguments.length > 1) {
      const method = node.expression.name.text;
      const texts = method === "route" || METHODS.has(method) ? evaluate(node.arguments[0]!, exports) : [];
      for (const text of texts.filter((value) => value.startsWith("/"))) {
        const path = text.replaceAll(HOLE, ":p");
        if (method !== "route") paths.push({ path, file: node.getSourceFile().fileName });
        else if (path !== "/") mounts.push({ mount: path, file: routerFile(node.arguments[1]!, exports) });
      }
    }
    ts.forEachChild(node, visit);
  };
  for (const source of sources) if (source.fileName.startsWith(`${GATEWAY}/`)) visit(source);
  return new Set(paths.flatMap(({ path, file }) => {
    const own = mounts.filter((mount) => mount.file === file);
    return [path, ...(own.length > 0 ? own : mounts).map(({ mount }) => mount + path)];
  }));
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

export function isRegistered(route: string, registrations: Registrations): boolean {
  return [...registrations].some((pattern) => serves(pattern, route));
}

export function findNonGatewayProblems(
  routes: ReadonlyMap<string, readonly string[]>,
  registrations: Registrations,
  paths: Readonly<Record<string, string>>,
): string[] {
  return Object.entries(paths).flatMap(([path, reason]) => [
    ...(isRegistered(path, registrations) ? [`The gateway registers ${path}: classify it instead`] : []),
    ...(reason.trim() === "" ? [`Missing reason for ${path}`] : []),
    ...(routes.has(path) ? [] : [`Stale non-gateway path ${path}`]),
  ]);
}
