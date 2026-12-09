/**
 * FDE routes (spec 2789 §8, layer D1). `GET /api/fde/customers`: the customer orgs the
 * signed-in actor serves as an FDE, for the org switcher's "Customers · as FDE" group.
 * Gated on `fde_fleets`; a closed gate answers 503.
 */
import { FdeCustomerListSchema } from "@matrix-os/contracts";
import { Hono } from "hono";
import type { ActorResolver } from "../organizations/actor.js";
import type { TeamOrgGate } from "../team/feature-gate.js";
import { mapTeamError, noStore, requireTeamActor } from "../team/http.js";
import type { FdeEngagements } from "./engagements.js";

export function createFdeRoutes(options: { gate: TeamOrgGate; resolveActor: ActorResolver; engagements: FdeEngagements }): Hono {
  const app = new Hono();
  app.get("/api/fde/customers", async (c) => {
    const actorId = await requireTeamActor(c, { ...options, flag: "fde_fleets" });
    if (actorId instanceof Response) return actorId;
    try {
      noStore(c);
      return c.json(FdeCustomerListSchema.parse({ customers: await options.engagements.listCustomers(actorId) }));
    } catch (error: unknown) {
      return mapTeamError(c, "FDE customer listing", error);
    }
  });
  return app;
}
