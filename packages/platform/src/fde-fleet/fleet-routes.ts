/**
 * Fleet routes (spec 2789 §8; layers D2, D3), behind `fde_fleets`:
 * templates of an organization (the FDE's own org), quotes and batches for a customer org.
 */
import {
  CreateFleetBatchInputSchema,
  CreateFleetTemplateInputSchema,
  FleetBatchSchema,
  FleetQuoteInputSchema,
  FleetQuoteSchema,
  FleetTemplateListSchema,
  FleetTemplateSchema,
  FleetViewSchema,
  UpdateFleetTemplateInputSchema,
} from "@matrix-os/contracts";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Kysely } from "kysely";
import { z } from "zod/v4";
import type { ActorResolver } from "../organizations/actor.js";
import type { TeamOrgGate } from "../team/feature-gate.js";
import { mapTeamError, noStore, parseOrganizationId, parseTeamJson, requireTeamActor, teamJson } from "../team/http.js";
import { requireOrgAdmin, requireOrgMember, type OrgAccessDeps } from "../team/org-access.js";
import { requireFleetPermission } from "./access.js";
import type { FdeFleetDatabase } from "./database.js";
import type { FleetQuotesAndBatches } from "./quotes-batches.js";
import type { FleetTemplates } from "./templates.js";
import { readFleet } from "./fleet-read.js";

const IdSchema = z.uuid();

export function createFleetRoutes(options: OrgAccessDeps & {
  gate: TeamOrgGate;
  resolveActor: ActorResolver;
  db: Kysely<FdeFleetDatabase>;
  templates: FleetTemplates;
  orders: FleetQuotesAndBatches;
  resolveNames?(actorIds: readonly string[]): Promise<Map<string, string>>;
  now?: () => Date;
}): Hono {
  const app = new Hono();
  const jsonLimit = bodyLimit({ maxSize: 16 * 1024, onError: (c) => teamJson(c, "Request too large", 413) });
  const templateLimit = bodyLimit({ maxSize: 64 * 1024, onError: (c) => teamJson(c, "Request too large", 413) });
  const preamble = async (c: Context) => {
    const actorId = await requireTeamActor(c, { ...options, flag: "fde_fleets" });
    if (actorId instanceof Response) return actorId;
    const organizationId = parseOrganizationId(c);
    if (!organizationId) return teamJson(c, "Invalid request", 422);
    return { actorId, organizationId };
  };
  const fleet = (context: { actorId: string; organizationId: string }, permission: "fleet.read" | "fleet.provision") =>
    requireFleetPermission(options.db, { ...context, permission, now: (options.now ?? (() => new Date()))(), isCurrentMember: (input) => options.projection.isCurrentMember(input) });

  app.get("/api/organizations/:orgId/fleet/templates", async (c) => {
    const context = await preamble(c);
    if (context instanceof Response) return context;
    try {
      await requireOrgMember(options, context);
      noStore(c);
      return c.json(FleetTemplateListSchema.parse({ templates: await options.templates.list(context.organizationId) }));
    } catch (error: unknown) {
      return mapTeamError(c, "fleet template listing", error);
    }
  });

  app.post("/api/organizations/:orgId/fleet/templates", templateLimit, async (c) => {
    const context = await preamble(c);
    if (context instanceof Response) return context;
    const input = await parseTeamJson(c, CreateFleetTemplateInputSchema);
    if (!input) return teamJson(c, "Invalid request", 422);
    try {
      await requireOrgAdmin(options, context);
      noStore(c);
      return c.json(FleetTemplateSchema.parse(await options.templates.create({ ownerOrganizationId: context.organizationId, ...input, actorId: context.actorId })), 201);
    } catch (error: unknown) {
      return mapTeamError(c, "fleet template creation", error);
    }
  });

  app.patch("/api/organizations/:orgId/fleet/templates/:templateId", templateLimit, async (c) => {
    const context = await preamble(c);
    if (context instanceof Response) return context;
    const templateId = IdSchema.safeParse(c.req.param("templateId"));
    const input = await parseTeamJson(c, UpdateFleetTemplateInputSchema);
    if (!templateId.success || !input) return teamJson(c, "Invalid request", 422);
    try {
      await requireOrgAdmin(options, context);
      noStore(c);
      return c.json(FleetTemplateSchema.parse(await options.templates.update({ ownerOrganizationId: context.organizationId, templateId: templateId.data, ...input })));
    } catch (error: unknown) {
      return mapTeamError(c, "fleet template update", error);
    }
  });

  app.post("/api/organizations/:orgId/fleet/quotes", jsonLimit, async (c) => {
    const context = await preamble(c);
    if (context instanceof Response) return context;
    const input = await parseTeamJson(c, FleetQuoteInputSchema);
    if (!input) return teamJson(c, "Invalid request", 422);
    try {
      await fleet(context, "fleet.provision");
      const template = await options.templates.get(input.templateId);
      // A template is usable only by members of the organization that owns it.
      if (!template) return teamJson(c, "Template not found", 422);
      await requireOrgMember(options, { organizationId: template.ownerOrganizationId, actorId: context.actorId });
      const organization = await options.repository.getOrganization(context.organizationId);
      noStore(c);
      return c.json(FleetQuoteSchema.parse(await options.orders.quote({ ...input, organizationId: context.organizationId, organizationName: organization?.name ?? "the customer", actorId: context.actorId })), 201);
    } catch (error: unknown) {
      return mapTeamError(c, "fleet quote", error);
    }
  });

  app.post("/api/organizations/:orgId/fleet/batches", jsonLimit, async (c) => {
    const context = await preamble(c);
    if (context instanceof Response) return context;
    const input = await parseTeamJson(c, CreateFleetBatchInputSchema);
    if (!input) return teamJson(c, "Invalid request", 422);
    try {
      await fleet(context, "fleet.provision");
      noStore(c);
      return c.json(FleetBatchSchema.parse(await options.orders.createBatch({ ...input, ...context })), 201);
    } catch (error: unknown) {
      return mapTeamError(c, "fleet batch", error);
    }
  });

  app.get("/api/organizations/:orgId/fleet", async (c) => {
    const context = await preamble(c);
    if (context instanceof Response) return context;
    const cursor = c.req.query("cursor");
    if (cursor !== undefined && !/^[A-Za-z0-9_-]{1,256}$/.test(cursor)) return teamJson(c, "Invalid request", 422);
    try {
      await fleet(context, "fleet.read");
      const view = await readFleet(options.db, {
        organizationId: context.organizationId, now: (options.now ?? (() => new Date()))(),
        ...(cursor ? { cursor } : {}), ...(options.resolveNames ? { resolveNames: options.resolveNames } : {}),
      });
      if (view === "invalid_cursor") return teamJson(c, "Invalid request", 422);
      noStore(c);
      return c.json(FleetViewSchema.parse(view));
    } catch (error: unknown) {
      return mapTeamError(c, "fleet read", error);
    }
  });

  app.get("/api/organizations/:orgId/fleet/batches/:batchId", async (c) => {
    const context = await preamble(c);
    if (context instanceof Response) return context;
    const batchId = IdSchema.safeParse(c.req.param("batchId"));
    if (!batchId.success) return teamJson(c, "Invalid request", 422);
    try {
      await fleet(context, "fleet.read");
      const batch = await options.orders.batch(context.organizationId, batchId.data);
      if (!batch) return teamJson(c, "Batch not found", 404);
      noStore(c);
      return c.json(FleetBatchSchema.parse(batch));
    } catch (error: unknown) {
      return mapTeamError(c, "fleet batch read", error);
    }
  });

  return app;
}
