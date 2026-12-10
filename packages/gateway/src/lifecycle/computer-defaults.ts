import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sql, type Kysely } from "kysely";
import {
  ComputerDefaultsSchema, INITIAL_COMPUTER_DEFAULTS, UpdateComputerDefaultsSchema, type ComputerDefaults,
} from "@matrix-os/contracts/lifecycle";
import { lifecycleFlagOn, type FlagReader } from "./gate.js";

const path = "/api/studio/computer-defaults";
const columns = sql`COALESCE(computer_id::text, 'primary') AS "defaultComputer",
  keep_agents_running AS "keepAgentsRunning", revision`;

/** Owner Main is the common authority for Web and Desktop, even while another computer is selected. */
export function createComputerDefaultsRoutes(options: {
  ownerDb?: Kysely<any>;
  runtimeOwnerId?: string;
  getOwnerId(c: Context): string | null;
  isInteractiveOwner?: (c: Context) => boolean;
  env?: NodeJS.ProcessEnv;
  flagOn?: FlagReader;
}) {
  const routes = new Hono();
  const db = options.ownerDb;
  let ready: Promise<unknown> | undefined;

  routes.use(path, async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (!await lifecycleFlagOn(options.flagOn, options.env, "studio_v2_lifecycle")
      || (options.env?.MATRIX_RUNTIME_SLOT ?? "primary") !== "primary"
      || options.env?.MATRIX_SUBSTRATE === "owned" || !db || !options.runtimeOwnerId) {
      return c.json({ error: "unavailable" }, 503);
    }
    const owner = options.getOwnerId(c);
    if (!owner) return c.json({ error: "unauthorized" }, 401);
    if (owner !== options.runtimeOwnerId || !options.isInteractiveOwner?.(c)) {
      return c.json({ error: "forbidden" }, 403);
    }
    ready ??= db.transaction().execute(async tx => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(current_schema()), hashtext('studio_computer_defaults'))`.execute(tx);
      await sql`CREATE TABLE IF NOT EXISTS studio_computer_defaults (
        owner TEXT PRIMARY KEY, computer_id UUID, keep_agents_running BOOLEAN NOT NULL,
        revision INTEGER NOT NULL CHECK (revision > 0)
      )`.execute(tx);
    }).catch((error: unknown) => { ready = undefined; throw error; });
    await ready;
    return next();
  });
  routes.onError((error, c) => {
    console.error("[computer-defaults] request failed", error.name);
    return c.json({ error: "unavailable" }, 503);
  });
  routes.get(path, async c => {
    const { rows } = await sql<ComputerDefaults>`SELECT ${columns} FROM studio_computer_defaults
      WHERE owner = ${options.runtimeOwnerId}`.execute(db!);
    return c.json(ComputerDefaultsSchema.parse(rows[0] ?? INITIAL_COMPUTER_DEFAULTS));
  });
  routes.put(path, bodyLimit({ maxSize: 1024, onError: c => c.json({ error: "invalid_request" }, 413) }), async c => {
    let body: unknown;
    try { body = await c.req.json(); } catch (error) {
      if (error instanceof SyntaxError) return c.json({ error: "invalid_request" }, 400);
      throw error;
    }
    const parsed = UpdateComputerDefaultsSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
    const { defaultComputer, keepAgentsRunning, baseRevision } = parsed.data;
    const id = defaultComputer === "primary" ? null : defaultComputer;
    const owner = options.runtimeOwnerId;
    const statement = baseRevision === 0
      ? sql<ComputerDefaults>`INSERT INTO studio_computer_defaults (owner, computer_id, keep_agents_running, revision)
          VALUES (${owner}, ${id}, ${keepAgentsRunning}, 1) ON CONFLICT (owner) DO NOTHING RETURNING ${columns}`
      : sql<ComputerDefaults>`UPDATE studio_computer_defaults SET computer_id = ${id}, keep_agents_running = ${keepAgentsRunning},
          revision = revision + 1 WHERE owner = ${owner} AND revision = ${baseRevision} RETURNING ${columns}`;
    const { rows } = await statement.execute(db!);
    return rows[0] ? c.json(ComputerDefaultsSchema.parse(rows[0])) : c.json({ error: "revision_conflict" }, 409);
  });
  return routes;
}
