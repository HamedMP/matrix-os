import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sql, type Kysely } from "kysely";
import {
  MCP_BUILTIN_SETTINGS_PATH, McpBuiltinIdSchema, McpBuiltinSettingSchema, McpBuiltinListSchema, McpBuiltinSetResultSchema,
  type McpBuiltinId,
} from "@matrix-os/contracts/public-api/mcp";
import { createAppOsOwnerResolver } from "./app-os/owner.js";
import { isInteractiveOwnerPrincipal } from "./request-principal.js";

const descriptions = {
  "matrix-core": "Matrix OS and connected service tools",
  "matrix-agents": "Coordinate agents and their terminals",
  "matrix-browser": "Browse using the computer's browser tools",
  "matrix-memory": "Recall and manage saved memories",
} satisfies Record<McpBuiltinId, string>;

interface SettingsOptions {
  env: NodeJS.ProcessEnv;
  isEnabled(): Promise<boolean>;
  read(): Promise<readonly McpBuiltinId[]>;
  write(id: McpBuiltinId, enabled: boolean): Promise<readonly McpBuiltinId[]>;
  count(): Promise<Record<McpBuiltinId, number | null>>;
}

export function createMcpBuiltinSettingsRoutes(options: SettingsOptions): Hono {
  const routes = new Hono();
  const resolveOwner = createAppOsOwnerResolver(options.env);
  for (const path of [MCP_BUILTIN_SETTINGS_PATH, MCP_BUILTIN_SETTINGS_PATH + "/:serverId"]) {
    routes.use(path, async (c, next) => {
      c.header("cache-control", "no-store");
      const owner = resolveOwner(c);
      if (!owner.ok) return c.json({ error: "forbidden" }, owner.status);
      if (!isInteractiveOwnerPrincipal(c, owner.principal)) return c.json({ error: "forbidden" }, 403);
      if (!await options.isEnabled()) return c.json({ error: "unavailable" }, 503);
      await next();
    });
  }
  routes.onError((error, c) => {
    console.warn("[mcp-settings] unavailable", error.name);
    return c.json({ error: "unavailable" }, 503);
  });
  const row = (id: McpBuiltinId, disabled: readonly McpBuiltinId[], toolCount: number | null) => {
    const enabled = !disabled.includes(id);
    return { id, name: id, description: descriptions[id], enabled, toolCount,
      status: !enabled ? "disabled" : toolCount === null ? "unavailable" : "ready" };
  };
  routes.get(MCP_BUILTIN_SETTINGS_PATH, async c => {
    const [disabled, counts] = await Promise.all([options.read(), options.count()]);
    return c.json(McpBuiltinListSchema.parse({ items: McpBuiltinIdSchema.options.map(id => row(id, disabled, counts[id])) }));
  });
  routes.put(MCP_BUILTIN_SETTINGS_PATH + "/:serverId", bodyLimit({ maxSize: 1024 }), async c => {
    const id = McpBuiltinIdSchema.safeParse(c.req.param("serverId"));
    let payload: unknown;
    try {
      payload = await c.req.json();
    } catch (error: unknown) {
      if (!(error instanceof SyntaxError)) throw error;
      return c.json({ error: "invalid_request" }, 400);
    }
    const input = McpBuiltinSettingSchema.safeParse(payload);
    if (!id.success || !input.success) return c.json({ error: "invalid_request" }, 400);
    const counts = await options.count();
    if (counts[id.data] === null) return c.json({ error: "unavailable" }, 503);
    const disabled = await options.write(id.data, input.data.enabled);
    return c.json(McpBuiltinSetResultSchema.parse({ server: row(id.data, disabled, counts[id.data]) }));
  });
  return routes;
}

/** One owner-owned computer preference. Concurrent toggles of different groups update separate rows. */
export function createMcpBuiltinPreferences<Database>(db: Kysely<Database>, ownerId: string, slot: string) {
  let ready: Promise<unknown> | undefined;
  async function bootstrap() {
    ready ??= db.transaction().execute(async tx => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(current_schema()), hashtext('studio_mcp_disabled_builtins'))`.execute(tx);
      await sql`CREATE TABLE IF NOT EXISTS studio_mcp_disabled_builtins (
        owner_id TEXT NOT NULL, runtime_slot TEXT NOT NULL,
        server_id TEXT NOT NULL CHECK (server_id IN ('matrix-core', 'matrix-agents', 'matrix-browser', 'matrix-memory')),
        PRIMARY KEY (owner_id, runtime_slot, server_id)
      )`.execute(tx);
    }).catch((error: unknown) => { ready = undefined; throw error; });
    await ready;
  }

  async function read() {
    await bootstrap();
    const result = await sql<{ server_id: string }>`SELECT server_id FROM studio_mcp_disabled_builtins
      WHERE owner_id = ${ownerId} AND runtime_slot = ${slot} LIMIT 4`.execute(db);
    return McpBuiltinIdSchema.array().parse(result.rows.map(row => row.server_id));
  }

  return {
    read,
    async readForRun() {
      try {
        return await read();
      } catch (error: unknown) {
        console.warn("[mcp-settings] tool preferences unavailable", error instanceof Error ? error.name : "UnknownError");
        return McpBuiltinIdSchema.options;
      }
    },
    async write(id: McpBuiltinId, enabled: boolean) {
      await bootstrap();
      if (enabled) {
        await sql`DELETE FROM studio_mcp_disabled_builtins WHERE owner_id = ${ownerId}
          AND runtime_slot = ${slot} AND server_id = ${id}`.execute(db);
      } else {
        await sql`INSERT INTO studio_mcp_disabled_builtins (owner_id, runtime_slot, server_id)
          VALUES (${ownerId}, ${slot}, ${id}) ON CONFLICT DO NOTHING`.execute(db);
      }
      return read();
    },
  };
}
