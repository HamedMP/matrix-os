/**
 * No integrations on factory computers (spec 2730 "Employee computer
 * isolation"). The platform writes `MATRIX_PROVISIONING_CLASS=factory` into a
 * factory computer's host env. There the gateway refuses every integration and
 * connected-account route before any handler runs, starts no local Pipedream
 * client, and never proxies to the platform's integration API. The platform
 * refuses those calls too: a factory computer never holds the handle token
 * they require.
 */
import type { Hono } from "hono";

/** Route prefixes that reach the owner's integrations, connected accounts or integration-backed capabilities. */
export const FACTORY_BLOCKED_INTEGRATION_PREFIXES = [
  "/api/integrations",
  "/api/bridge/service",
  "/api/bridge/capabilities",
  "/api/data-imports",
  "/api/mcp-servers",
] as const;

export function isFactoryComputerEnv(env: NodeJS.ProcessEnv): boolean {
  return env.MATRIX_PROVISIONING_CLASS?.trim() === "factory";
}

/** Normalized (case, repeated and trailing slashes) so no spelling of a blocked path slips past. */
export function factoryIntegrationPathBlocked(path: string): boolean {
  const normalized = path.toLowerCase().replace(/\/{2,}/g, "/").replace(/\/+$/, "");
  return FACTORY_BLOCKED_INTEGRATION_PREFIXES.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`));
}

const REFUSAL = { error: "Integrations are not available on this computer" } as const;

/** Mount first, before auth and every route, so no integration handler can answer on a factory computer. */
export function installFactoryIntegrationGuard(app: Hono, env: NodeJS.ProcessEnv): void {
  if (!isFactoryComputerEnv(env)) return;
  app.use("*", async (c, next) => {
    if (factoryIntegrationPathBlocked(c.req.path)) return c.json(REFUSAL, 403);
    await next();
  });
}

/** A JSON 403 for code paths that are reached without the route guard. */
export function factoryIntegrationRefusal(): Response {
  return Response.json(REFUSAL, { status: 403 });
}
