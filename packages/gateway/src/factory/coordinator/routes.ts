/**
 * `/api/factory/*` on the main gateway (spec 2730 "Auth matrix"). Every route
 * resolves the caller first; on a computer that is not the owner's primary
 * slot every route answers 404, so employee computers expose nothing here.
 */
import { Hono } from "hono";
import { FACTORY_API_BASE, factoryErrorBody } from "@matrix-os/contracts/factory";
import type { CoordinatorContext } from "./context.js";
import { registerMemberRoutes, type MemberRouteDeps } from "./routes-member.js";
import { registerIdentityRoutes } from "./routes-identity.js";
import { registerOwnerRoutes, type OwnerRouteOptions } from "./routes-owner.js";
import type { EmployeeIdentityService } from "../identity/service.js";
import type { LinkedAccountsService } from "../identity/linked-accounts.js";
import { CALLER_KEY, mapRouteError } from "./routes-shared.js";
import type { FactoryAccessPort, FactoryDevGithubTokenPort } from "./types.js";

export interface FactoryRouteOptions extends Omit<MemberRouteDeps, "ctx" | "access"> {
  ctx: CoordinatorContext;
  access: FactoryAccessPort;
  /** False on employee (non-primary) computers: every route answers 404. */
  isPrimary: boolean;
  localMode: boolean;
  devGithubToken?: FactoryDevGithubTokenPort | null;
  employeeStatus: OwnerRouteOptions["employeeStatus"];
  /** Avatars and Slack/Linear persona; null answers the avatar routes factory_unavailable. */
  identity?: EmployeeIdentityService | null;
  linkedAccounts?: LinkedAccountsService | null;
}

export function createFactoryRoutes(options: FactoryRouteOptions): Hono {
  const app = new Hono();
  const api = new Hono();
  api.onError((error, c) => mapRouteError(c, error, options.ctx.log));
  api.use("*", async (c, next) => {
    if (!options.isPrimary) return c.json(factoryErrorBody("not_primary_computer"), 404);
    const who = await options.access.caller(c);
    if (!who) return c.json(factoryErrorBody("forbidden"), 401);
    c.set(CALLER_KEY as never, who as never);
    await next();
  });
  registerOwnerRoutes(api, options.ctx, {
    localMode: options.localMode, devGithubToken: options.devGithubToken ?? null, access: options.access, employeeStatus: options.employeeStatus,
  });
  registerIdentityRoutes(api, {
    ctx: options.ctx, access: options.access, identity: options.identity ?? null, linkedAccounts: options.linkedAccounts ?? null,
  });
  registerMemberRoutes(api, {
    ctx: options.ctx, access: options.access, commands: options.commands, claims: options.claims, status: options.status,
    ...(options.platformAccess ? { platformAccess: options.platformAccess } : {}),
  });
  api.notFound((c) => c.json(factoryErrorBody("not_found"), 404));
  app.route(FACTORY_API_BASE, api);
  return app;
}
