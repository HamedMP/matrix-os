/**
 * `GET|PUT /api/share-links/defaults` (spec 2789 R-27, layer C1). The links
 * themselves come from each workstream's client-side `ShareLinkSource`.
 */
import { ShareLinkDefaultsSchema, UpdateShareLinkDefaultsInputSchema } from "@matrix-os/contracts";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Kysely } from "kysely";
import type { ActorResolver } from "../organizations/actor.js";
import type { TeamOrgDatabase } from "./database.js";
import type { TeamOrgGate } from "./feature-gate.js";
import { mapTeamError, noStore, parseTeamJson, requireTeamActor, teamJson } from "./http.js";
import { readShareLinkDefaults, writeShareLinkDefaults } from "./share-link-defaults.js";

export function createShareLinkRoutes(options: { gate: TeamOrgGate; resolveActor: ActorResolver; db: Kysely<TeamOrgDatabase> }): Hono {
  const app = new Hono();
  const jsonLimit = bodyLimit({ maxSize: 1024, onError: (c) => teamJson(c, "Request too large", 413) });
  app.get("/api/share-links/defaults", async (c) => {
    const actorId = await requireTeamActor(c, options);
    if (actorId instanceof Response) return actorId;
    try {
      noStore(c);
      return c.json(ShareLinkDefaultsSchema.parse(await readShareLinkDefaults(options.db, actorId)));
    } catch (error: unknown) {
      return mapTeamError(c, "share link defaults read", error);
    }
  });
  app.put("/api/share-links/defaults", jsonLimit, async (c) => {
    const actorId = await requireTeamActor(c, options);
    if (actorId instanceof Response) return actorId;
    const input = await parseTeamJson(c, UpdateShareLinkDefaultsInputSchema);
    if (!input) return teamJson(c, "Invalid request", 422);
    try {
      noStore(c);
      return c.json(ShareLinkDefaultsSchema.parse(await writeShareLinkDefaults(options.db, actorId, input)));
    } catch (error: unknown) {
      return mapTeamError(c, "share link defaults write", error);
    }
  });
  return app;
}
