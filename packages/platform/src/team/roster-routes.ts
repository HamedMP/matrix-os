/**
 * `GET /api/organizations/:orgId/team` (spec 2789 §8, layer A1).
 * Auth: signed-in actor who is a current member. Non-members and unknown
 * organizations get the same generic 404. A closed gate answers 503.
 */
import { TeamRosterPageSchema, TeamRosterQuerySchema } from "@matrix-os/contracts";
import { Hono } from "hono";
import type { ActorResolver } from "../organizations/actor.js";
import type { TeamOrgGate } from "./feature-gate.js";
import { mapTeamError, noStore, parseOrganizationId, requireTeamActor, teamJson } from "./http.js";
import { readTeamRoster, type TeamRosterDeps } from "./roster-read.js";

export function createTeamRosterRoutes(options: TeamRosterDeps & {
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

  return app;
}
