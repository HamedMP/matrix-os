/**
 * Payer routes (spec 2789 §8, layer D5), behind `fde_fleets`:
 * `GET|POST /api/organizations/:orgId/payer` and `POST /api/organizations/:orgId/payer/decide`.
 * Read and request: a customer admin or an active FDE. Decide: a customer admin who is not an FDE here.
 */
import { OrganizationPayerSchema, PayerChangeInputSchema, PayerDecisionInputSchema } from "@matrix-os/contracts";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Kysely } from "kysely";
import type { ActorResolver } from "../organizations/actor.js";
import type { TeamOrgGate } from "../team/feature-gate.js";
import { mapTeamError, noStore, parseOrganizationId, parseTeamJson, requireTeamActor, teamJson } from "../team/http.js";
import { reconcileOrFail, type OrgAccessDeps } from "../team/org-access.js";
import { requireFleetPermission } from "./access.js";
import type { FdeFleetDatabase } from "./database.js";
import type { OrganizationPayers } from "./payer.js";

export function createPayerRoutes(options: Pick<OrgAccessDeps, "projection"> & {
  gate: TeamOrgGate;
  resolveActor: ActorResolver;
  db: Kysely<FdeFleetDatabase>;
  payers: OrganizationPayers;
}): Hono {
  const app = new Hono();
  const jsonLimit = bodyLimit({ maxSize: 4 * 1024, onError: (c) => teamJson(c, "Request too large", 413) });
  const preamble = async (c: Context) => {
    const actorId = await requireTeamActor(c, { ...options, flag: "fde_fleets" });
    if (actorId instanceof Response) return actorId;
    const organizationId = parseOrganizationId(c);
    if (!organizationId) return teamJson(c, "Invalid request", 422);
    return { actorId, organizationId };
  };
  const rights = async (context: { actorId: string; organizationId: string }, permission: "billing.payer.request" | "billing.payer.decide", fresh = false) => {
    // A change or decision refreshes roles from Clerk first, so a just-demoted admin is refused at once.
    if (fresh) await reconcileOrFail(options.projection, context.organizationId);
    const permissions = await requireFleetPermission(options.db, { ...context, permission, isCurrentMember: (input) => options.projection.isCurrentMember(input) });
    return { canRequest: permissions.has("billing.payer.request"), canDecide: permissions.has("billing.payer.decide") };
  };
  const view = async (c: Context, organizationId: string, can: { canRequest: boolean; canDecide: boolean }, status: 200 | 202 = 200) => {
    noStore(c);
    return c.json(OrganizationPayerSchema.parse(await options.payers.view(organizationId, can)), status);
  };

  app.get("/api/organizations/:orgId/payer", async (c) => {
    const context = await preamble(c);
    if (context instanceof Response) return context;
    try {
      return await view(c, context.organizationId, await rights(context, "billing.payer.request"));
    } catch (error: unknown) {
      return mapTeamError(c, "payer read", error);
    }
  });

  app.post("/api/organizations/:orgId/payer", jsonLimit, async (c) => {
    const context = await preamble(c);
    if (context instanceof Response) return context;
    const input = await parseTeamJson(c, PayerChangeInputSchema);
    if (!input) return teamJson(c, "Invalid request", 422);
    try {
      const can = await rights(context, "billing.payer.request", true);
      const outcome = await options.payers.requestChange({ ...context, ...input, actorIsCustomerAdmin: can.canDecide });
      return await view(c, context.organizationId, can, outcome === "pending" ? 202 : 200);
    } catch (error: unknown) {
      return mapTeamError(c, "payer request", error);
    }
  });

  app.post("/api/organizations/:orgId/payer/decide", jsonLimit, async (c) => {
    const context = await preamble(c);
    if (context instanceof Response) return context;
    const input = await parseTeamJson(c, PayerDecisionInputSchema);
    if (!input) return teamJson(c, "Invalid request", 422);
    try {
      const can = await rights(context, "billing.payer.decide", true);
      await options.payers.decide({ ...context, ...input });
      return await view(c, context.organizationId, can);
    } catch (error: unknown) {
      return mapTeamError(c, "payer decision", error);
    }
  });
  return app;
}
