/**
 * Employee identity and linked-account routes (spec 2730 "Employees", "Who
 * can do what"):
 * - `PATCH /employees/:id/identity`, `PUT|DELETE /employees/:id/avatar`: owner only.
 * - `GET /employees/:id/avatar`: owner and members of at least one project (the
 *   same check as listing employees), with the image's etag for caching.
 * - `GET /linked-accounts`: owner and members of the factory's projects.
 * - `PUT /linked-accounts/:userId/github`: the person themselves, or the owner.
 * - `PUT /linked-accounts/:userId/linear`: owner only (a manual Linear user).
 */
import type { Hono } from "hono";
import {
  EmployeeParamsSchema, FACTORY_AVATAR_CONTENT_TYPES, FACTORY_AVATAR_MAX_BYTES, LinkedPersonParamsSchema, SetGithubLinkBodySchema,
  SetLinearLinkBodySchema, UpdateEmployeeIdentityBodySchema,
} from "@matrix-os/contracts/factory";
import type { EmployeeIdentityService } from "../identity/service.js";
import type { LinkedAccountsService } from "../identity/linked-accounts.js";
import type { EmployeeRow } from "../store/repository.js";
import { toFactoryEmployee } from "../store/mappers.js";
import type { CoordinatorContext } from "./context.js";
import type { FactoryAccessPort } from "./types.js";
import { body, caller, fail, limit, params, requireOwner } from "./routes-shared.js";

/** A little room over the image cap so an oversized upload answers 413 from the check, not a cut body. */
const AVATAR_BODY_LIMIT = FACTORY_AVATAR_MAX_BYTES + 1;

export interface IdentityRouteDeps {
  ctx: CoordinatorContext;
  /** Members with project access may read avatars, as they may list employees; others are refused. */
  access: FactoryAccessPort;
  identity: EmployeeIdentityService | null;
  linkedAccounts: LinkedAccountsService | null;
}

export function registerIdentityRoutes(app: Hono, deps: IdentityRouteDeps): void {
  const { ctx } = deps;
  const publishEmployee = (row: EmployeeRow) => ctx.events.publish({
    event: { type: "employee.updated", employeeId: row.id, revision: Number(row.revision), at: ctx.now().toISOString() }, projectId: null,
  });
  async function view(row: EmployeeRow) {
    const roles = await ctx.store.listEmployeeRoles([row.id]);
    const active = await ctx.store.activeStageRunForEmployee(row.id);
    return { employee: toFactoryEmployee(row, roles, active?.id ?? null) };
  }
  const identity = () => deps.identity ?? fail("factory_unavailable", 503);
  const linked = () => deps.linkedAccounts ?? fail("factory_unavailable", 503);

  app.patch("/employees/:employeeId/identity", limit(), async (c) => {
    requireOwner(c);
    const { employeeId } = params(c, EmployeeParamsSchema);
    const input = await body(c, UpdateEmployeeIdentityBodySchema);
    const row = await ctx.store.updateEmployeeIdentity(employeeId, input.baseRevision, {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.bio !== undefined ? { bio: input.bio } : {}),
      ...(input.signatureStyle !== undefined ? { signatureStyle: input.signatureStyle } : {}),
    });
    publishEmployee(row);
    return c.json(await view(row));
  });

  app.put("/employees/:employeeId/avatar", limit(AVATAR_BODY_LIMIT), async (c) => {
    requireOwner(c);
    const { employeeId } = params(c, EmployeeParamsSchema);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const row = await identity().uploadAvatar(employeeId, bytes);
    return c.json(await view(row));
  });

  app.delete("/employees/:employeeId/avatar", limit(), async (c) => {
    requireOwner(c);
    const { employeeId } = params(c, EmployeeParamsSchema);
    const row = await identity().removeAvatar(employeeId);
    return c.json(await view(row));
  });

  app.get("/employees/:employeeId/avatar", async (c) => {
    const who = caller(c);
    if (!who.owner) {
      const projects = await deps.access.projectIds(who);
      if (projects !== "all" && projects.length === 0) fail("forbidden", 403);
    }
    const { employeeId } = params(c, EmployeeParamsSchema);
    const row = await ctx.store.getEmployee(employeeId);
    if (!row) fail("not_found", 404);
    const image = await identity().readAvatar(row);
    if (!image) fail("not_found", 404);
    const etag = `"${image.etag}"`;
    c.header("ETag", etag);
    c.header("Cache-Control", "private, max-age=86400");
    c.header("X-Content-Type-Options", "nosniff");
    if (c.req.header("if-none-match") === etag) return c.body(null, 304);
    c.header("Content-Type", FACTORY_AVATAR_CONTENT_TYPES[image.type]);
    return c.body(new Uint8Array(image.bytes));
  });

  app.get("/linked-accounts", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(await linked().list(caller(c)));
  });

  app.put("/linked-accounts/:userId/github", limit(), async (c) => {
    const who = caller(c);
    const { userId } = params(c, LinkedPersonParamsSchema);
    const input = await body(c, SetGithubLinkBodySchema);
    return c.json({ person: await linked().setGithub(who, userId, input.login) });
  });

  app.put("/linked-accounts/:userId/linear", limit(), async (c) => {
    const who = requireOwner(c);
    const { userId } = params(c, LinkedPersonParamsSchema);
    const input = await body(c, SetLinearLinkBodySchema);
    return c.json({ person: await linked().setLinear(who, userId, input.email) });
  });
}
