import { CHAT_EXPECTED_TARGET_HEADER, parseChatExpectedTargetHeader } from "@matrix-os/contracts";
import { STUDIO_HARNESS_HOME_PATH, UpdateHarnessHomeSchema, type HarnessHome } from "@matrix-os/contracts/lifecycle";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sql } from "kysely";
import type { RuntimeIdentitySource } from "../chat/expected-target.js";
import { lifecycleFlagOn } from "./gate.js";
import type { OwnerSettingsOptions } from "./owner-settings-guard.js";

const unavailable: HarnessHome = Object.freeze({ supported: false, useMyHomeFolder: false, revision: 0 });
const initial: HarnessHome = Object.freeze({ supported: true, useMyHomeFolder: true, revision: 0 });
const columns = sql`revision, use_my_home_folder AS "useMyHomeFolder"`;
type PreferenceRow = Pick<HarnessHome, "revision" | "useMyHomeFolder">;
type Scope = { ownerId: string; machineId: string; runtimeSlot: string };

export interface HarnessHomeResourceOptions extends OwnerSettingsOptions {
  runtimeIdentity: RuntimeIdentitySource;
  supportsNativeHome?: () => Promise<boolean>;
}

/** Mount on the selected runtime, behind its existing browser origin and principal middleware. */
export function createHarnessHomeResource(options: HarnessHomeResourceOptions) {
  const routes = new Hono();
  const path = STUDIO_HARNESS_HOME_PATH;
  const db = options.ownerDb;
  let ready: Promise<void> | undefined;

  function runtimeScope(): Scope | null {
    const here = options.runtimeIdentity();
    return options.runtimeOwnerId && here.machineId && here.runtimeSlot
      ? { ownerId: options.runtimeOwnerId, machineId: here.machineId, runtimeSlot: here.runtimeSlot } : null;
  }

  async function ensureTable() {
    if (!db) throw new Error("Missing owner database");
    ready ??= db.transaction().execute(async (transaction) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(current_schema()), hashtext('studio_harness_home'))`.execute(transaction);
      await sql`CREATE TABLE IF NOT EXISTS studio_harness_home (
        owner TEXT NOT NULL, machine_id TEXT NOT NULL, runtime_slot TEXT NOT NULL,
        use_my_home_folder BOOLEAN NOT NULL, revision INTEGER NOT NULL CHECK (revision > 0),
        PRIMARY KEY (owner, machine_id, runtime_slot)
      )`.execute(transaction);
    }).catch((error: unknown) => { ready = undefined; throw error; });
    await ready;
    return db;
  }

  async function current(scope: Scope): Promise<HarnessHome> {
    if (!await options.supportsNativeHome?.()) return unavailable;
    const database = await ensureTable();
    const { rows: [row] } = await sql<PreferenceRow>`SELECT ${columns} FROM studio_harness_home
      WHERE owner = ${scope.ownerId} AND machine_id = ${scope.machineId} AND runtime_slot = ${scope.runtimeSlot}`.execute(database);
    return row ? { ...row, supported: true } : initial;
  }

  function isEnabled() { return lifecycleFlagOn(options.flagOn, options.env, "studio_v2_lifecycle"); }
  const tooLarge = (c: Context) => c.json({ error: "invalid_request" }, 413);
  routes.onError((error, c) => {
    console.warn("[harness-home] Preference unavailable:", error.name);
    return c.json({ error: "unavailable" }, 503);
  });
  routes.use(path, async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (!await isEnabled() || !options.runtimeOwnerId) return c.json({ error: "unavailable" }, 503);
    const owner = options.getOwnerId(c);
    if (!owner) return c.json({ error: "unauthorized" }, 401);
    if (owner !== options.runtimeOwnerId || !options.isInteractiveOwner?.(c)) return c.json({ error: "forbidden" }, 403);
    return next();
  });
  routes.get(path, async (c) => {
    const scope = runtimeScope();
    return scope ? c.json(await current(scope)) : c.json({ error: "unavailable" }, 503);
  });
  routes.put(path, bodyLimit({ maxSize: 1024, onError: tooLarge }), async (c) => {
    const scope = runtimeScope();
    if (!scope) return c.json({ error: "unavailable" }, 503);
    const expected = parseChatExpectedTargetHeader(c.req.header(CHAT_EXPECTED_TARGET_HEADER));
    if (expected.status !== "present") return c.json({ error: "invalid_request" }, 400);
    const { ownerId, machineId, runtimeSlot } = scope;
    if (expected.target.ownerId !== ownerId || expected.target.machineId !== machineId || expected.target.runtimeSlot !== runtimeSlot) {
      return c.json({ error: "target_changed" }, 409);
    }
    let body: unknown;
    try { body = await c.req.json(); }
    catch (error: unknown) {
      if (error instanceof SyntaxError) return c.json({ error: "invalid_request" }, 400);
      throw error;
    }
    const parsed = UpdateHarnessHomeSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
    if (!await options.supportsNativeHome?.()) return c.json({ error: "unavailable" }, 503);
    const { baseRevision, useMyHomeFolder } = parsed.data;
    const database = await ensureTable();
    const statement = baseRevision === 0
      ? sql<PreferenceRow>`INSERT INTO studio_harness_home (owner, machine_id, runtime_slot, use_my_home_folder, revision)
        VALUES (${ownerId}, ${machineId}, ${runtimeSlot}, ${useMyHomeFolder}, 1)
        ON CONFLICT (owner, machine_id, runtime_slot) DO NOTHING RETURNING ${columns}`
      : sql<PreferenceRow>`UPDATE studio_harness_home SET use_my_home_folder = ${useMyHomeFolder}, revision = revision + 1
        WHERE owner = ${ownerId} AND machine_id = ${machineId} AND runtime_slot = ${runtimeSlot}
          AND revision = ${baseRevision} RETURNING ${columns}`;
    const { rows: [row] } = await statement.execute(database);
    if (row) return c.json({ ...row, supported: true });
    const state = await current(scope);
    return c.json({ error: "revision_conflict", currentRevision: state.revision }, 409);
  });
  return {
    routes,
    async read(): Promise<HarnessHome> {
      const scope = runtimeScope();
      return scope && await isEnabled() ? current(scope) : unavailable;
    },
  };
}
