/**
 * Handover routes (spec 2789 §8, layer D6), behind `fde_fleets`:
 * `GET /api/organizations/:orgId/handover` (preview and latest) and `POST` (start or resume).
 * Start: an FDE with an active engagement, a fresh sign-in (step-up, 10 min) and the typed org name.
 * A replay of the same idempotency key by the same FDE resumes that handover.
 */
import { HandoverInputSchema, HandoverPreviewSchema, HandoverSchema } from "@matrix-os/contracts";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Kysely } from "kysely";
import type { ActorResolver } from "../organizations/actor.js";
import type { TeamOrgGate } from "../team/feature-gate.js";
import { mapTeamError, noStore, parseOrganizationId, parseTeamJson, requireTeamActor, teamJson, TeamOrgError } from "../team/http.js";
import { reconcileOrFail, type OrgAccessDeps } from "../team/org-access.js";
import { fleetPermissionSet } from "./access.js";
import type { FdeFleetDatabase } from "./database.js";
import type { FdeHandovers } from "./handover.js";
import type { StepUpResolver } from "../team/step-up.js";

export type { StepUpResolver } from "../team/step-up.js";

export function createHandoverRoutes(options: Pick<OrgAccessDeps, "projection"> & {
  gate: TeamOrgGate;
  resolveActor: ActorResolver;
  resolveStepUp?: StepUpResolver;
  db: Kysely<FdeFleetDatabase>;
  handovers: FdeHandovers;
  now?: () => Date;
}): Hono {
  const app = new Hono();
  const jsonLimit = bodyLimit({ maxSize: 4 * 1024, onError: (c) => teamJson(c, "Request too large", 413) });
  const now = options.now ?? (() => new Date());
  const preamble = async (c: Context) => {
    const actorId = await requireTeamActor(c, { ...options, flag: "fde_fleets" });
    if (actorId instanceof Response) return actorId;
    const organizationId = parseOrganizationId(c);
    if (!organizationId) return teamJson(c, "Invalid request", 422);
    return { actorId, organizationId };
  };
  const isActiveFde = async (context: { actorId: string; organizationId: string }) => {
    const engagement = await options.db.selectFrom("organization_fde_engagements").select("state")
      .where("organization_id", "=", context.organizationId).where("fde_actor_id", "=", context.actorId).executeTakeFirst();
    return engagement?.state === "active";
  };

  app.get("/api/organizations/:orgId/handover", async (c) => {
    const context = await preamble(c);
    if (context instanceof Response) return context;
    try {
      const permissions = await fleetPermissionSet(options.db, { ...context, now: now(), isCurrentMember: (input) => options.projection.isCurrentMember(input) });
      if (!permissions.has("fleet.read")) throw new TeamOrgError("forbidden", "Forbidden");
      noStore(c);
      return c.json(HandoverPreviewSchema.parse(await options.handovers.preview(context.organizationId, context.actorId)));
    } catch (error: unknown) {
      return mapTeamError(c, "handover preview", error);
    }
  });

  app.post("/api/organizations/:orgId/handover", jsonLimit, async (c) => {
    const context = await preamble(c);
    if (context instanceof Response) return context;
    const input = await parseTeamJson(c, HandoverInputSchema);
    if (!input) return teamJson(c, "Invalid request", 422);
    try {
      if (!(await options.projection.isCurrentMember(context))) throw new TeamOrgError("not_found", "Organization not found");
      if (!(await options.handovers.findOwn(context.organizationId, context.actorId, input.idempotencyKey))) {
        if (!(await isActiveFde(context))) throw new TeamOrgError("forbidden", "Forbidden");
        if (!options.resolveStepUp || !(await options.resolveStepUp(c, context.actorId))) throw new TeamOrgError("forbidden", "Sign in again to hand over");
        // The new owner must be a customer admin by Clerk's current roles, not ones up to 60 s old.
        await reconcileOrFail(options.projection, context.organizationId);
      }
      noStore(c);
      return c.json(HandoverSchema.parse(await options.handovers.start({ ...input, ...context })));
    } catch (error: unknown) {
      return mapTeamError(c, "handover", error);
    }
  });
  return app;
}
