/**
 * Org billing routes (WS-11 D7; WS-15 review R7), behind `fde_fleets` (capability AND flag, fails closed):
 *  - `GET  /api/organizations/:orgId/billing/account`: an org admin, or an active FDE (who needs to know
 *    whether the customer can pay).
 *  - `POST /api/organizations/:orgId/billing/setup`: an org admin (roles refreshed from Clerk, fail
 *    closed), a sign-in within 10 minutes, `bodyLimit`, 5 per org per window.
 * Returns a Stripe Checkout URL in setup mode; nothing is charged.
 */
import { OrganizationBillingAccountSchema, OrganizationBillingSetupResultSchema } from "@matrix-os/contracts";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Kysely } from "kysely";
import type { ActorResolver } from "../organizations/actor.js";
import { createBoundedRateLimiter } from "../request-admission.js";
import { fleetPermissionSet } from "../fde-fleet/access.js";
import type { TeamOrgGate } from "../team/feature-gate.js";
import { mapTeamError, noStore, parseOrganizationId, requireTeamActor, teamJson, TeamOrgError } from "../team/http.js";
import { requireOrgAdmin, type OrgAccessDeps } from "../team/org-access.js";
import type { StepUpResolver } from "../team/step-up.js";
import type { OrganizationBillingAccounts } from "./accounts.js";
import type { OrgBillingDatabase } from "./database.js";
import type { FdeFleetDatabase } from "../fde-fleet/database.js";

export const ORG_BILLING_SETUPS_PER_WINDOW = 5;

export function createOrgBillingRoutes(options: OrgAccessDeps & {
  gate: TeamOrgGate;
  resolveActor: ActorResolver;
  resolveStepUp?: StepUpResolver;
  db: Kysely<OrgBillingDatabase>;
  accounts: OrganizationBillingAccounts;
}): Hono {
  const app = new Hono();
  const perOrg = createBoundedRateLimiter(ORG_BILLING_SETUPS_PER_WINDOW);
  const preamble = async (c: Context) => {
    const actorId = await requireTeamActor(c, { ...options, flag: "fde_fleets" });
    if (actorId instanceof Response) return actorId;
    const organizationId = parseOrganizationId(c);
    if (!organizationId) return teamJson(c, "Invalid request", 422);
    return { actorId, organizationId };
  };

  app.get("/api/organizations/:orgId/billing/account", async (c) => {
    const context = await preamble(c);
    if (context instanceof Response) return context;
    try {
      const permissions = await fleetPermissionSet(options.db as unknown as Kysely<FdeFleetDatabase>, { ...context, isCurrentMember: (input) => options.projection.isCurrentMember(input) });
      if (!permissions.has("billing.payer.request")) throw new TeamOrgError("forbidden", "Forbidden");
      noStore(c);
      return c.json(OrganizationBillingAccountSchema.parse(await options.accounts.account(context.organizationId)));
    } catch (error: unknown) {
      return mapTeamError(c, "org billing account", error);
    }
  });

  app.post("/api/organizations/:orgId/billing/setup", bodyLimit({ maxSize: 1024, onError: (c) => teamJson(c, "Request too large", 413) }), async (c) => {
    const context = await preamble(c);
    if (context instanceof Response) return context;
    try {
      const access = await requireOrgAdmin(options, context);
      if (!options.resolveStepUp || !(await options.resolveStepUp(c, context.actorId))) throw new TeamOrgError("forbidden", "Sign in again to change billing");
      if (!perOrg.check(context.organizationId)) return teamJson(c, "Too many requests", 429);
      noStore(c);
      return c.json(OrganizationBillingSetupResultSchema.parse(await options.accounts.startSetup(context.organizationId, access.organizationName)));
    } catch (error: unknown) {
      return mapTeamError(c, "org billing setup", error);
    }
  });
  return app;
}
