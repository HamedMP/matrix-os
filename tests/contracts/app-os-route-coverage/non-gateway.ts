import { NO_SOCKETS, isRegistered, isSocket, unresolvedMount, type Registrations } from "./gateway-routes.js";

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
  ...group("Platform: scoped access tokens (spec 2773 K1-K4)", ["/api/tokens", "/api/tokens/:p"]),
  ...group("Platform: computers, provisioning and previews", [
    "/api/auth/computers",
    "/api/auth/owned-computers",
    "/api/auth/owned-computers/:p",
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
  ...group("Platform: shared lists, shared apps and connection tickets; the gateway only refuses them when collaboration is not configured", [
    "/api/collaboration/connections",
    "/api/collaboration/inbox",
    "/api/collaboration/owner-runtime/connections",
    "/api/collaboration/shared",
    "/api/collaboration/shared-apps",
    "/api/collaboration/shared-apps/:p",
    "/api/collaboration/shared-apps/:p/launch",
  ]),
  ...group("Platform: Slack and WhatsApp connections", [
    "/api/slack/oauth/callback",
    "/api/whatsapp/settings",
  ]),
  ...group("Nobody: dead client code. No component uses the useVoice hook, and no server registers this socket", ["/ws/voice"]),
  ...group("Nobody: the gateway retired this route for /api/notifications/preferences. Only unused Native Mobile client methods still name it", [
    "/api/coding-agents/notification-preferences",
  ]),
]);

export function onlyGatewayRoutes(routes: ReadonlyMap<string, string[]>): Map<string, string[]> {
  return new Map([...routes].filter(([route]) => !Object.hasOwn(NON_GATEWAY_PATHS, route)));
}

/** Routes clients use that nothing in the gateway answers. A classification cannot excuse one: only an entry above can. */
export function findUnservedRoutes(routes: ReadonlyMap<string, readonly string[]>, registrations: Registrations, sockets = NO_SOCKETS): string[] {
  return [...routes]
    .filter(([route]) => !isRegistered(route, registrations, sockets) && (isSocket(route, sockets) || unresolvedMount(route, registrations) === undefined))
    .map(([route, files]) => `No gateway ${isSocket(route, sockets) ? "WebSocket upgrade" : "handler"} serves ${route} in ${files.join(", ")}`);
}

export function findNonGatewayProblems(
  routes: ReadonlyMap<string, readonly string[]>,
  registrations: Registrations,
  paths: Readonly<Record<string, string>>,
  sockets = NO_SOCKETS,
): string[] {
  return Object.entries(paths).flatMap(([path, reason]) => {
    const unresolved = unresolvedMount(path, registrations);
    return [
      ...(isRegistered(path, registrations, sockets) ? [`The gateway registers ${path}: classify it instead`] : []),
      ...(unresolved === undefined ? [] : [`Cannot tell who serves ${path}: the router mounted at ${unresolved} is not resolved`]),
      ...(reason.trim() === "" ? [`Missing reason for ${path}`] : []),
      ...(routes.has(path) ? [] : [`Stale non-gateway path ${path}`]),
    ];
  });
}
