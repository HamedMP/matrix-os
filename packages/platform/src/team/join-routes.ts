/**
 * Join routes (spec 2789 §8–§9, layer A3). The code always travels in the
 * body, never in a path, so it stays out of request logs.
 * - `POST /api/join/landing`: public; 30/min per source and 10/min per code.
 * - `POST /api/join/accept`: signed-in actor.
 * - `POST /api/join/request`: public; always 202, Postgres-counted hourly caps.
 * - `GET /api/organizations/:orgId/join-requests`: org admins; who is waiting on approval links.
 * - `POST /api/organizations/:orgId/invites/:inviteId/decide`: org admins; revision-checked.
 *
 * Link invites need `team_invite_links`. The public and accept routes learn the
 * invite's kind from the code, so `TeamJoin` applies that gate (503) once it has.
 */
import {
  AcceptInviteResultSchema,
  InviteLandingSchema,
  InviteRedemptionDecisionInputSchema,
  JoinCodeInputSchema,
  JoinRequestNewInputSchema,
  JoinRequestNewResultSchema,
  JoinRequestPageSchema,
  JoinRequestQuerySchema,
  TeamInviteIdSchema,
} from "@matrix-os/contracts";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ActorResolver } from "../organizations/actor.js";
import { createBoundedRateLimiter } from "../request-admission.js";
import type { TeamOrgGate } from "./feature-gate.js";
import { mapTeamError, noStore, parseOrganizationId, parseTeamJson, requireTeamActor, teamJson } from "./http.js";
import { hashInviteCode } from "./invite-codes.js";
import type { TeamJoin } from "./join.js";
import { requireOrgAdmin, type OrgAccessDeps } from "./org-access.js";

const JSON_LIMIT_BYTES = 4 * 1024;

export function createTeamJoinRoutes(options: OrgAccessDeps & {
  gate: TeamOrgGate;
  resolveActor: ActorResolver;
  join: TeamJoin;
  /** Rate-limit key for the caller's network source (trusted edge header or socket). */
  sourceKey(c: Context): string;
  available?: boolean;
}): Hono {
  const app = new Hono();
  const jsonLimit = bodyLimit({ maxSize: JSON_LIMIT_BYTES, onError: (c) => teamJson(c, "Request too large", 413) });
  const perSource = createBoundedRateLimiter(30);
  const perCode = createBoundedRateLimiter(10);

  /** Public routes are gated on the platform-wide flag value (no actor yet). */
  const publicGate = async (c: Context) => {
    try {
      if (!(await options.gate.isEnabled("studio_v2_team_org", "platform:team-join"))) return teamJson(c, "unavailable", 503);
    } catch (error: unknown) {
      console.warn("[team] feature gate failed", error instanceof Error ? error.name : "UnknownError");
      return teamJson(c, "unavailable", 503);
    }
    return null;
  };

  app.post("/api/join/landing", jsonLimit, async (c) => {
    const closed = await publicGate(c);
    if (closed) return closed;
    const input = await parseTeamJson(c, JoinCodeInputSchema);
    if (!input) return teamJson(c, "Invalid request", 422);
    if (!perSource.check(`landing:${options.sourceKey(c)}`) || !perCode.check(`landing:${hashInviteCode(input.code).toString("hex")}`)) {
      return teamJson(c, "Too many requests", 429);
    }
    try {
      c.header("Referrer-Policy", "no-referrer");
      noStore(c);
      return c.json(InviteLandingSchema.parse(await options.join.landing(input.code)));
    } catch (error: unknown) {
      return mapTeamError(c, "invite landing", error);
    }
  });

  app.post("/api/join/accept", jsonLimit, async (c) => {
    const actorId = await requireTeamActor(c, options);
    if (actorId instanceof Response) return actorId;
    if (options.available === false) return teamJson(c, "Organizations unavailable", 503);
    const input = await parseTeamJson(c, JoinCodeInputSchema);
    if (!input) return teamJson(c, "Invalid request", 422);
    if (!perSource.check(`accept:${actorId}`)) return teamJson(c, "Too many requests", 429);
    try {
      noStore(c);
      return c.json(AcceptInviteResultSchema.parse(await options.join.accept(input.code, actorId)));
    } catch (error: unknown) {
      return mapTeamError(c, "invite acceptance", error);
    }
  });

  app.post("/api/join/request", jsonLimit, async (c) => {
    const closed = await publicGate(c);
    if (closed) return closed;
    const input = await parseTeamJson(c, JoinRequestNewInputSchema);
    if (!input) return teamJson(c, "Invalid request", 422);
    // Same answer whether or not anything was stored, so the route reveals nothing.
    if (perSource.check(`request:${options.sourceKey(c)}`)) {
      try {
        await options.join.requestNew(input.code, input.email);
      } catch (error: unknown) {
        console.warn("[team] new-invite request failed", error instanceof Error ? error.name : "UnknownError");
      }
    }
    noStore(c);
    return c.json(JoinRequestNewResultSchema.parse({ accepted: true }), 202);
  });

  app.get("/api/organizations/:orgId/join-requests", async (c) => {
    const actorId = await requireTeamActor(c, { ...options, flag: "team_invite_links" });
    if (actorId instanceof Response) return actorId;
    if (options.available === false) return teamJson(c, "Organizations unavailable", 503);
    const organizationId = parseOrganizationId(c);
    const query = JoinRequestQuerySchema.safeParse(c.req.query());
    if (!organizationId || !query.success) return teamJson(c, "Invalid request", 422);
    try {
      const access = await requireOrgAdmin(options, { organizationId, actorId });
      const page = await options.join.joinRequests({ organizationId, organizationSlug: access.organizationSlug, limit: query.data.limit, ...(query.data.cursor ? { cursor: query.data.cursor } : {}) });
      noStore(c);
      return c.json(JoinRequestPageSchema.parse(page));
    } catch (error: unknown) {
      return mapTeamError(c, "join request listing", error);
    }
  });

  app.post("/api/organizations/:orgId/invites/:inviteId/decide", jsonLimit, async (c) => {
    const actorId = await requireTeamActor(c, { ...options, flag: "team_invite_links" });
    if (actorId instanceof Response) return actorId;
    if (options.available === false) return teamJson(c, "Organizations unavailable", 503);
    const organizationId = parseOrganizationId(c);
    const inviteId = TeamInviteIdSchema.safeParse(c.req.param("inviteId"));
    const input = await parseTeamJson(c, InviteRedemptionDecisionInputSchema);
    if (!organizationId || !inviteId.success || !input) return teamJson(c, "Invalid request", 422);
    try {
      await requireOrgAdmin(options, { organizationId, actorId });
      const result = await options.join.decide({ organizationId, inviteId: inviteId.data, actorId: input.actorId, revision: input.revision, decision: input.decision, decidedBy: actorId });
      noStore(c);
      return c.json(AcceptInviteResultSchema.parse(result));
    } catch (error: unknown) {
      return mapTeamError(c, "invite decision", error);
    }
  });

  return app;
}
