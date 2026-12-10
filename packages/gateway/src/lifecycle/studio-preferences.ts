import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sql } from "kysely";
import {
  DEFAULT_CLI_PREFERENCES, DEFAULT_MCP_APPROVALS, MAX_SHORTCUT_OVERRIDES, StudioPreferenceChanges,
} from "@matrix-os/contracts/lifecycle";
import { ownerSettingsGuard, type OwnerSettingsOptions } from "./owner-settings-guard.js";

type Resource = keyof typeof StudioPreferenceChanges;
interface PreferenceRow {
  revision: number;
  settings: Record<string, string | boolean>;
  field_revisions: Record<string, number>;
  reset_floor: number;
}

function snapshot(resource: Resource, row?: PreferenceRow) {
  const revision = row?.revision ?? 0;
  const saved = row?.settings ?? {};
  if (resource === "keybindings") return { revision, overrides: saved };
  const defaults = resource === "cli" ? DEFAULT_CLI_PREFERENCES : DEFAULT_MCP_APPROVALS;
  return { ...defaults, ...saved, revision };
}

export function createStudioPreferencesRoutes(options: OwnerSettingsOptions) {
  const app = new Hono();
  const db = options.ownerDb;
  const owner = options.runtimeOwnerId;
  const guard = ownerSettingsGuard(options);
  const limit = bodyLimit({ maxSize: 24 * 1024, onError: c => c.json({ error: "invalid_request" }, 413) });
  let ready: Promise<unknown> | undefined;
  app.onError((error, c) => {
    console.error("[studio-preferences] request failed", error.name);
    return c.json({ error: "unavailable" }, 503);
  });
  for (const resource of Object.keys(StudioPreferenceChanges) as Resource[]) {
    const path = "/api/studio/" + resource;
    app.use(path, guard, async (_c, next) => {
      ready ??= db!.transaction().execute(async tx => {
        await sql`SELECT pg_advisory_xact_lock(hashtext(current_schema()), hashtext('studio_owner_preferences'))`.execute(tx);
        await sql`CREATE TABLE IF NOT EXISTS studio_owner_preferences (
          owner TEXT NOT NULL, resource TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
          settings JSONB NOT NULL DEFAULT '{}', field_revisions JSONB NOT NULL DEFAULT '{}',
          reset_floor INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (owner, resource)
        )`.execute(tx);
      }).catch((error: unknown) => { ready = undefined; throw error; });
      await ready;
      return next();
    });
    const select = sql<PreferenceRow>`SELECT revision, settings, field_revisions, reset_floor
      FROM studio_owner_preferences WHERE owner = ${owner} AND resource = ${resource}`;
    app.get(path, async c => c.json(snapshot(resource, (await select.execute(db!)).rows[0])));
    app.put(path, limit, async c => {
      let body: unknown;
      try { body = await c.req.json(); } catch (error) {
        if (error instanceof SyntaxError) return c.json({ error: "invalid_request" }, 400);
        throw error;
      }
      const input = StudioPreferenceChanges[resource].safeParse(body);
      if (!input.success) return c.json({ error: "invalid_request" }, 400);
      const { baseRevision, changes } = input.data;
      return db!.transaction().execute(async tx => {
        await sql`INSERT INTO studio_owner_preferences (owner, resource) VALUES (${owner}, ${resource})
          ON CONFLICT (owner, resource) DO NOTHING`.execute(tx);
        const { rows: [row] } = await sql<PreferenceRow>`${select} FOR UPDATE`.execute(tx);
        if (!row) throw new Error("Missing preference row");
        const fields = Object.keys(changes).filter(field => baseRevision > row.revision
          || baseRevision < (row.field_revisions[field] ?? row.reset_floor));
        if (fields.length) return c.json({ error: "revision_conflict", currentRevision: row.revision, fields }, 409);

        const revision = row.revision + 1;
        const settings = { ...row.settings };
        const versions = { ...row.field_revisions };
        for (const [field, value] of Object.entries(changes)) {
          if (value === null) delete settings[field];
          else settings[field] = value;
          versions[field] = revision;
        }
        if (Object.keys(settings).length > MAX_SHORTCUT_OVERRIDES) return c.json({ error: "too_many_overrides" }, 400);
        // Retain recent reset revisions so an old client cannot resurrect a binding. When the
        // history fills, older clients editing an absent field must reload once.
        let floor = row.reset_floor;
        if (Object.keys(versions).length > 2 * MAX_SHORTCUT_OVERRIDES) {
          for (const field of Object.keys(versions)) {
            if (Object.hasOwn(settings, field)) continue;
            floor = Math.max(floor, versions[field]!);
            delete versions[field];
          }
        }
        await sql`UPDATE studio_owner_preferences SET revision = ${revision},
          settings = ${JSON.stringify(settings)}::jsonb, field_revisions = ${JSON.stringify(versions)}::jsonb,
          reset_floor = ${floor} WHERE owner = ${owner} AND resource = ${resource}`.execute(tx);
        return c.json(snapshot(resource, { revision, settings, field_revisions: versions, reset_floor: floor }));
      });
    });
  }
  return app;
}
