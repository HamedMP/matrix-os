/**
 * Owner routes (spec 2730 "Auth matrix"): factory and role files with their
 * versions, and employees (hire registration, retire, pins). Project members
 * may list employees; every other route here is owner-only. Mutations carry body limits.
 */
import { createHash } from "node:crypto";
import type { Context, Hono } from "hono";
import { z } from "zod/v4";
import {
  DiffQuerySchema, EmployeeParamsSchema, EmployeeStatusMessageSchema, FactoryError, FactoryParamsSchema, HireEmployeeBodySchema, PinEmployeeRoleBodySchema,
  RestoreFactoryFileBodySchema, RetireEmployeeBodySchema, RoleParamsSchema, SaveDevGithubTokenBodySchema, SaveFactoryFileBodySchema,
  type FactoryFileKind, type FactoryRelayMessageOf,
} from "@matrix-os/contracts/factory";
import type { FactorySaveResult } from "../files/registry.js";
import type { FactoryRelayResult } from "../relay/types.js";
import type { EmployeeRow } from "../store/repository.js";
import { toFactoryEmployee } from "../store/mappers.js";
import type { CoordinatorContext } from "./context.js";
import type { FactoryAccessPort, FactoryDevGithubTokenPort } from "./types.js";
import { body, caller, fail, limit, params, query, requireOwner } from "./routes-shared.js";

export interface OwnerRouteOptions {
  /** Local test mode: local employees may be registered (development only). */
  localMode: boolean;
  /** Local test mode: the setup notice saves the development GitHub token here. */
  devGithubToken?: FactoryDevGithubTokenPort | null;
  /** Members with project access may list employees; others are refused. */
  access: FactoryAccessPort;
  /** The coordinator's `employee.status` handler, applied to the runner's reply to a hire's status request. */
  employeeStatus(message: FactoryRelayMessageOf<"employee.status">, origin: { slot: string }): Promise<FactoryRelayResult>;
}

const DEV_TOKEN_BODY_BYTES = 4 * 1024;
/** Optimistic concurrency for restores: the latest version the owner saw; a newer save makes the restore 409. */
const RestoreBodySchema = RestoreFactoryFileBodySchema.extend({ baseVersion: z.number().int().min(1).optional() });

function saveResponse(result: FactorySaveResult, kind: FactoryFileKind) {
  if (result.ok) return { version: result.version, summary: result.summary };
  if (result.code === "revision_conflict") fail("revision_conflict", 409);
  if (result.code === "version_not_found") fail("version_not_found", 404);
  if (result.issues.some((issue) => issue.code === "stage_not_available" || issue.code === "trigger_not_available")) fail("stage_not_available", 400);
  return fail(kind === "factory" ? "invalid_factory_file" : "invalid_role_file", 400);
}

/** Stable ids from the client's idempotency key, so a retried hire returns the same employee. */
function hireIds(clientRequestId: string): { id: string; localSlot: string } {
  const hex = createHash("sha256").update(`factory-hire:${clientRequestId}`).digest("hex");
  return { id: `emp_${hex.slice(0, 24)}`, localSlot: `local-${hex.slice(0, 12)}` };
}

export function registerOwnerRoutes(app: Hono, ctx: CoordinatorContext, options: OwnerRouteOptions): void {
  const publishFiles = (kind: FactoryFileKind, id: string, version: number | null) => ctx.events.publish({
    event: { type: "files.updated", kind, id, version, at: ctx.now().toISOString() }, projectId: null, ownerOnly: true,
  });
  const publishEmployee = (row: EmployeeRow) => ctx.events.publish({
    event: { type: "employee.updated", employeeId: row.id, revision: Number(row.revision), at: ctx.now().toISOString() }, projectId: null,
  });

  for (const kind of ["factory", "role"] as const) {
    const base = kind === "factory" ? "/factories" : "/roles";
    const idOf = (c: Context) => (kind === "factory"
      ? params(c, FactoryParamsSchema).factoryId : params(c, RoleParamsSchema).roleId);
    const paramName = kind === "factory" ? ":factoryId" : ":roleId";

    app.get(base, async (c) => {
      requireOwner(c);
      const files = kind === "factory" ? await ctx.registry.listFactories() : await ctx.registry.listRoles();
      return c.json({ files });
    });
    app.get(`${base}/${paramName}`, async (c) => {
      requireOwner(c);
      const detail = await ctx.registry.detail(kind, idOf(c));
      if (!detail) fail("not_found", 404);
      return c.json(detail);
    });
    app.get(`${base}/${paramName}/versions`, async (c) => {
      requireOwner(c);
      return c.json({ versions: await ctx.registry.history(kind, idOf(c)) });
    });
    app.get(`${base}/${paramName}/diff`, async (c) => {
      requireOwner(c);
      const { a, b } = query(c, DiffQuerySchema);
      const diff = await ctx.registry.diff(kind, idOf(c), a, b);
      if (diff === null) fail("version_not_found", 404);
      return c.json({ a, b, diff });
    });
    app.put(`${base}/${paramName}`, limit(96 * 1024), async (c) => {
      const owner = requireOwner(c);
      const id = idOf(c);
      const input = await body(c, SaveFactoryFileBodySchema);
      const save = kind === "factory" ? ctx.registry.saveFactory : ctx.registry.saveRole;
      const result = await save(id, input.content, { message: input.message, author: owner.actor, baseVersion: input.baseVersion });
      const response = saveResponse(result, kind);
      publishFiles(kind, id, response.version);
      return c.json(response);
    });
    app.post(`${base}/${paramName}/restore`, limit(), async (c) => {
      const owner = requireOwner(c);
      const id = idOf(c);
      const input = await body(c, RestoreBodySchema);
      const base = input.baseVersion !== undefined ? { baseVersion: input.baseVersion } : undefined;
      const response = saveResponse(await ctx.registry.restore(kind, id, input.version, owner.actor, input.message, base), kind);
      publishFiles(kind, id, response.version);
      return c.json(response);
    });
  }

  async function employeeView(row: EmployeeRow) {
    const roles = await ctx.store.listEmployeeRoles([row.id]);
    const active = await ctx.store.activeStageRunForEmployee(row.id);
    return toFactoryEmployee(row, roles, active?.id ?? null);
  }

  app.get("/employees", async (c) => {
    const who = caller(c);
    if (!who.owner) {
      const projects = await options.access.projectIds(who);
      if (projects !== "all" && projects.length === 0) fail("forbidden", 403);
    }
    const rows = await ctx.store.listEmployees();
    const roles = await ctx.store.listEmployeeRoles(rows.map((row) => row.id));
    const employees = [];
    for (const row of rows) {
      const active = await ctx.store.activeStageRunForEmployee(row.id);
      employees.push(toFactoryEmployee(row, roles, active?.id ?? null));
    }
    return c.json({ employees });
  });

  // Local test mode setup notice: the owner pastes a fine-grained token for one test repo. The token is never echoed or logged.
  app.post("/setup/dev-github-token", limit(DEV_TOKEN_BODY_BYTES), async (c) => {
    requireOwner(c);
    const devGithubToken = options.devGithubToken;
    if (!options.localMode || !devGithubToken) fail("local_mode_refused", 403);
    const input = await body(c, SaveDevGithubTokenBodySchema);
    await devGithubToken.save(input.token);
    return c.json({ saved: true as const });
  });

  app.post("/employees", limit(), async (c) => {
    requireOwner(c);
    const input = await body(c, HireEmployeeBodySchema);
    if (input.local && !options.localMode) fail("local_mode_refused", 403);
    if (!input.local && !input.runtimeSlot) fail("invalid_request", 400);
    const ids = hireIds(input.clientRequestId);
    const existing = await ctx.store.getEmployee(ids.id);
    // A retry finishes what an interrupted hire left undone: the direct thread and the status request.
    if (existing) return c.json({ employee: await employeeView(await completeHire(existing)) });
    const roles: Array<{ roleId: string; roleVersion: number }> = [];
    for (const role of input.roles) {
      const served = await ctx.registry.getRole(role.roleId, role.roleVersion);
      if (!served) fail("version_not_found", 404);
      roles.push({ roleId: served.id, roleVersion: served.version });
    }
    let row: EmployeeRow;
    try {
      // The employee and its direct thread commit together.
      row = await ctx.store.transaction(async (store) => {
        const created = await store.createEmployee({
          id: ids.id, name: input.name, runtimeSlot: input.local ? ids.localSlot : input.runtimeSlot!, local: input.local,
          accessSource: input.accessSource, status: input.local ? "ready" : "provisioning", roles,
        });
        await store.createThread({ id: ctx.newId("thr"), kind: "employee", employeeId: created.id });
        return created;
      });
    } catch (error) {
      // A concurrent retry of the same hire created it first.
      const raced = error instanceof FactoryError ? await ctx.store.getEmployee(ids.id) : undefined;
      if (!raced) throw error;
      return c.json({ employee: await employeeView(await completeHire(raced)) });
    }
    row = await requestStatus(row);
    publishEmployee(row);
    return c.json({ employee: await employeeView(row) }, 201);
  });

  /** Ask a remote employee for its status and apply the runner's reply (it answers in the response body). */
  async function requestStatus(row: EmployeeRow): Promise<EmployeeRow> {
    if (row.local || row.status !== "provisioning") return row;
    const result = await ctx.relay.send(row.runtime_slot, { type: "employee.status.request", employeeId: row.id }, { wake: true });
    if (result.status >= 300) {
      ctx.log(`new employee not reachable yet (${result.status})`);
      return row;
    }
    const reply = EmployeeStatusMessageSchema.safeParse(result.body);
    if (!reply.success || reply.data.employeeId !== row.id || reply.data.slot !== row.runtime_slot) {
      if (result.body !== undefined) ctx.log("new employee sent an unexpected status reply");
      return row;
    }
    const applied = await options.employeeStatus(reply.data, { slot: row.runtime_slot });
    if (applied.status >= 300) ctx.log(`new employee status not applied (${applied.status})`);
    return (await ctx.store.getEmployee(row.id)) ?? row;
  }

  async function completeHire(row: EmployeeRow): Promise<EmployeeRow> {
    if (row.retired_at) return row;
    if (!(await ctx.store.threadForEmployee(row.id))) {
      await ctx.store.createThread({ id: ctx.newId("thr"), kind: "employee", employeeId: row.id });
    }
    return requestStatus(row);
  }

  app.post("/employees/:employeeId/retire", limit(), async (c) => {
    requireOwner(c);
    const { employeeId } = params(c, EmployeeParamsSchema);
    const input = await body(c, RetireEmployeeBodySchema);
    const row = await ctx.store.retireEmployee(employeeId, input.baseRevision);
    publishEmployee(row);
    return c.json({ employee: await employeeView(row) });
  });

  app.post("/employees/:employeeId/pins", limit(), async (c) => {
    requireOwner(c);
    const { employeeId } = params(c, EmployeeParamsSchema);
    const input = await body(c, PinEmployeeRoleBodySchema);
    if (!(await ctx.registry.getRole(input.roleId, input.roleVersion))) fail("version_not_found", 404);
    const row = await ctx.store.pinEmployeeRole(employeeId, input.baseRevision, input.roleId, input.roleVersion);
    publishEmployee(row);
    return c.json({ employee: await employeeView(row) });
  });
}
