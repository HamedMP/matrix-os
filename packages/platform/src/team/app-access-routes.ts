/**
 * Viewer card and access-request routes (spec 2789 §8, layer B2).
 * - `GET  /api/team/apps/:appRef/viewer`: signed-in; one generic `no_access` for non-members and unknown apps.
 * - `GET|POST /api/team/apps/:appRef/access-requests`: list (the app owner only) and create (members).
 * - `GET  /api/team/access-requests?appId=`: pending requests on the caller's own apps (share dialog banner).
 * - `POST /api/team/access-requests/:requestId/decide`: the app owner only (403 for anyone else, org admins included); applies once.
 * `appRef` is a creator-hosted share scope id in this layer; org-app slugs arrive with B3.
 * Paths sit under `/api/team/` (spec §8 says `/api/apps/…`) because platform routes run before session
 * routing and would otherwise shadow the gateway's `/api/apps/:slug/*` namespace.
 */
import {
  AccessDecisionInputSchema,
  AccessRequestIdSchema,
  AccessRequestListSchema,
  AccessRequestSchema,
  AppScopeIdSchema,
  AppViewerSchema,
  CreateAccessRequestInputSchema,
} from "@matrix-os/contracts";
import { Hono } from "hono";
import { z } from "zod/v4";
import { bodyLimit } from "hono/body-limit";
import type { ActorResolver } from "../organizations/actor.js";
import type { TeamAppAccess } from "./app-access.js";
import type { TeamOrgGate } from "./feature-gate.js";
import { mapTeamError, noStore, parseTeamJson, requireTeamActor, teamJson } from "./http.js";

const JSON_LIMIT_BYTES = 4 * 1024;
const OwnerRequestsQuerySchema = z.object({ appId: z.string().regex(/^[A-Za-z0-9_-]{1,256}$/).optional() }).strict();

export function createTeamAppAccessRoutes(options: {
  gate: TeamOrgGate;
  resolveActor: ActorResolver;
  access: TeamAppAccess;
  available?: boolean;
}): Hono {
  const app = new Hono();
  const jsonLimit = bodyLimit({ maxSize: JSON_LIMIT_BYTES, onError: (c) => teamJson(c, "Request too large", 413) });

  app.get("/api/team/apps/:appRef/viewer", async (c) => {
    const actorId = await requireTeamActor(c, options);
    if (actorId instanceof Response) return actorId;
    if (options.available === false) return teamJson(c, "Organizations unavailable", 503);
    const scopeId = AppScopeIdSchema.safeParse(c.req.param("appRef"));
    noStore(c);
    // A malformed ref is indistinguishable from a missing app.
    if (!scopeId.success) return c.json(AppViewerSchema.parse({ state: "no_access" }));
    try {
      return c.json(AppViewerSchema.parse(await options.access.viewer(actorId, scopeId.data)));
    } catch (error: unknown) {
      return mapTeamError(c, "app viewer", error);
    }
  });

  app.get("/api/team/apps/:appRef/access-requests", async (c) => {
    const actorId = await requireTeamActor(c, options);
    if (actorId instanceof Response) return actorId;
    if (options.available === false) return teamJson(c, "Organizations unavailable", 503);
    const scopeId = AppScopeIdSchema.safeParse(c.req.param("appRef"));
    if (!scopeId.success) return teamJson(c, "App not found", 404);
    try {
      noStore(c);
      return c.json(AccessRequestListSchema.parse({ requests: await options.access.listRequests(actorId, scopeId.data) }));
    } catch (error: unknown) {
      return mapTeamError(c, "access request listing", error);
    }
  });

  app.post("/api/team/apps/:appRef/access-requests", jsonLimit, async (c) => {
    const actorId = await requireTeamActor(c, options);
    if (actorId instanceof Response) return actorId;
    if (options.available === false) return teamJson(c, "Organizations unavailable", 503);
    const scopeId = AppScopeIdSchema.safeParse(c.req.param("appRef"));
    const input = await parseTeamJson(c, CreateAccessRequestInputSchema);
    if (!scopeId.success) return teamJson(c, "App not found", 404);
    if (!input) return teamJson(c, "Invalid request", 422);
    try {
      const request = await options.access.createRequest({ actorId, scopeId: scopeId.data, level: input.level, ...(input.message ? { message: input.message } : {}) });
      noStore(c);
      return c.json(AccessRequestSchema.parse(request), 201);
    } catch (error: unknown) {
      return mapTeamError(c, "access request", error);
    }
  });

  app.get("/api/team/access-requests", async (c) => {
    const actorId = await requireTeamActor(c, options);
    if (actorId instanceof Response) return actorId;
    if (options.available === false) return teamJson(c, "Organizations unavailable", 503);
    const query = OwnerRequestsQuerySchema.safeParse(c.req.query());
    if (!query.success) return teamJson(c, "Invalid request", 422);
    const appId = query.data.appId;
    try {
      noStore(c);
      return c.json(AccessRequestListSchema.parse({ requests: await options.access.listForOwner(actorId, appId) }));
    } catch (error: unknown) {
      return mapTeamError(c, "owner access request listing", error);
    }
  });

  app.post("/api/team/access-requests/:requestId/decide", jsonLimit, async (c) => {
    const actorId = await requireTeamActor(c, options);
    if (actorId instanceof Response) return actorId;
    if (options.available === false) return teamJson(c, "Organizations unavailable", 503);
    const requestId = AccessRequestIdSchema.safeParse(c.req.param("requestId"));
    const input = await parseTeamJson(c, AccessDecisionInputSchema);
    if (!requestId.success || !input) return teamJson(c, "Invalid request", 422);
    try {
      const decided = await options.access.decide({ actorId, requestId: requestId.data, decision: input.decision, revision: input.revision });
      noStore(c);
      return c.json(AccessRequestSchema.parse(decided));
    } catch (error: unknown) {
      return mapTeamError(c, "access decision", error);
    }
  });

  return app;
}
