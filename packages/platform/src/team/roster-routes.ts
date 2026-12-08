/**
 * `GET /api/organizations/:orgId/team` (spec 2789 §8, layer A1).
 * Auth: signed-in actor who is a current member. Non-members and unknown
 * organizations get the same generic 404. A closed gate answers 503.
 */
import { TeamActorIdSchema, TeamMembershipIdSchema, TeamRosterPageSchema, TeamRosterQuerySchema } from "@matrix-os/contracts";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import type { ActorResolver } from "../organizations/actor.js";
import type { TeamOrgGate } from "./feature-gate.js";
import { mapTeamError, noStore, parseOrganizationId, parseTeamJson, requireTeamActor, teamJson } from "./http.js";
import { readTeamRoster, type TeamRosterDeps } from "./roster-read.js";
import { requireOrgAdmin, type OrgAccessDeps } from "./org-access.js";

export function createTeamRosterRoutes(options: TeamRosterDeps & Partial<OrgAccessDeps> & {
  gate: TeamOrgGate;
  resolveActor: ActorResolver;
  /** False when the organization projection could not be built (no Clerk/DB): every read is 503. */
  available?: boolean;
}): Hono {
  const app = new Hono();

  app.get("/api/organizations/:orgId/team", async (c) => {
    const actor = await requireTeamActor(c, options);
    if (actor instanceof Response) return actor;
    if (options.available === false) return teamJson(c, "Organizations unavailable", 503);
    const organizationId = parseOrganizationId(c);
    const query = TeamRosterQuerySchema.safeParse(c.req.query());
    if (!organizationId || !query.success) return teamJson(c, "Invalid request", 422);
    try {
      const result = await readTeamRoster(options, {
        organizationId,
        actorId: actor,
        limit: query.data.limit,
        ...(query.data.cursor ? { cursor: query.data.cursor } : {}),
      });
      if (result.kind === "invalid_cursor") return teamJson(c, "Invalid request", 422);
      if (result.kind === "not_found") return teamJson(c, "Organization not found", 404);
      noStore(c);
      return c.json(TeamRosterPageSchema.parse(result.page));
    } catch (error: unknown) {
      return mapTeamError(c, "roster read", error);
    }
  });

  const removalSchema = z.strictObject({ membershipId: TeamMembershipIdSchema });
  const removalLimit = bodyLimit({ maxSize: 1024, onError: (c) => teamJson(c, "Request too large", 413) });
  app.post("/api/organizations/:orgId/team/members/:actorId/remove", removalLimit, async (c) => {
    const actorId = await requireTeamActor(c, options);
    if (actorId instanceof Response) return actorId;
    const organizationId = parseOrganizationId(c);
    const target = TeamActorIdSchema.safeParse(c.req.param("actorId"));
    const input = await parseTeamJson(c, removalSchema);
    if (!organizationId || !target.success || !input) return teamJson(c, "Invalid request", 422);
    const { revokedJoins, repository, projection } = options;
    if (!revokedJoins || !repository.getMembership || !repository.getOrganization || !projection.reconcile) {
      return teamJson(c, "Organizations unavailable", 503);
    }
    try {
      await requireOrgAdmin({
        repository: { getMembership: repository.getMembership.bind(repository), getOrganization: repository.getOrganization.bind(repository) },
        projection: { isCurrentMember: projection.isCurrentMember, reconcile: projection.reconcile },
      }, { organizationId, actorId });
      await revokedJoins.remove({ organizationId, actorId, targetActorId: target.data, membershipId: input.membershipId });
      await projection.reconcile(organizationId).catch((error: unknown) => {
        console.warn("[team] projection refresh after removal failed", error instanceof Error ? error.name : "UnknownError");
      });
      noStore(c);
      return c.json({ ok: true });
    } catch (error: unknown) {
      return mapTeamError(c, "member removal", error);
    }
  });

  return app;
}
