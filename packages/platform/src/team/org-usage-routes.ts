/**
 * `GET /api/organizations/:orgId/usage?month=YYYY-MM` (spec 2789 R-10, A4): org admins only, roles
 * refreshed from Clerk (fail closed), behind `studio_v2_team_org`. The month defaults to the current one.
 */
import { OrgUsageMonthSchema, OrgUsageSchema } from "@matrix-os/contracts";
import { Hono } from "hono";
import type { Kysely } from "kysely";
import type { ActorResolver } from "../organizations/actor.js";
import type { TeamOrgDatabase } from "./database.js";
import type { TeamOrgGate } from "./feature-gate.js";
import { mapTeamError, noStore, parseOrganizationId, requireTeamActor, teamJson } from "./http.js";
import { requireOrgAdmin, type OrgAccessDeps } from "./org-access.js";
import { currentMonth, readOrgUsage } from "./org-usage.js";

export function createOrgUsageRoutes(options: OrgAccessDeps & {
  gate: TeamOrgGate;
  resolveActor: ActorResolver;
  db: Kysely<TeamOrgDatabase>;
  resolveNames?(actorIds: readonly string[]): Promise<Map<string, string>>;
  now?: () => Date;
}): Hono {
  const app = new Hono();
  const now = options.now ?? (() => new Date());
  app.get("/api/organizations/:orgId/usage", async (c) => {
    const actorId = await requireTeamActor(c, { ...options, flag: "studio_v2_team_org" });
    if (actorId instanceof Response) return actorId;
    const organizationId = parseOrganizationId(c);
    const rawMonth = c.req.query("month");
    const month = rawMonth === undefined ? currentMonth(now()) : OrgUsageMonthSchema.safeParse(rawMonth).data;
    if (!organizationId || !month) return teamJson(c, "Invalid request", 422);
    try {
      await requireOrgAdmin(options, { organizationId, actorId });
      noStore(c);
      return c.json(OrgUsageSchema.parse(await readOrgUsage(options.db, {
        organizationId, month, now: now(), ...(options.resolveNames ? { resolveNames: options.resolveNames } : {}),
      })));
    } catch (error: unknown) {
      return mapTeamError(c, "org usage", error);
    }
  });
  return app;
}
