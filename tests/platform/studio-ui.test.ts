/**
 * Composable UI (Hamed 14:0x) on a real platform database. Outcomes: an owner reads defaults at
 * revision 0; patches commit revision-guarded (of two writers on one revision exactly one wins);
 * invalid patches change nothing; undo restores the version before the latest change; reset
 * restores defaults; history stays capped; the rail surface is the same record Customize the
 * rail writes (D66); one owner never reads another's config.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sql, type Kysely } from "kysely";
import { createTestPlatformDb, destroyTestPlatformDb } from "./platform-db-test-helper.js";
import type { PlatformDB } from "../../packages/platform/src/db.js";
import { migrateStudioRail } from "../../packages/platform/src/studio-rail/migration.js";
import { createStudioRailRepository, type StudioRailDatabase } from "../../packages/platform/src/studio-rail/repository.js";
import { migrateStudioUi } from "../../packages/platform/src/studio-ui/migration.js";
import { createStudioUiRepository, STUDIO_UI_HISTORY_LIMIT, type StudioUiDatabase } from "../../packages/platform/src/studio-ui/repository.js";

let db: PlatformDB;
const alice = "user_alice";
const bob = "user_bob";

beforeEach(async () => {
  ({ db } = await createTestPlatformDb());
  await migrateStudioRail(db.kysely as never);
  await migrateStudioUi(db.kysely as never);
});
afterEach(async () => { await destroyTestPlatformDb(db); });

const rail = () => createStudioRailRepository(db.kysely as unknown as Kysely<StudioRailDatabase>);
const repo = (onCommitted?: (owner: string, surface: string, revision: number) => void, enableSidebarV2Persistence?: () => boolean) =>
  createStudioUiRepository(db.kysely as unknown as Kysely<StudioUiDatabase & StudioRailDatabase>, { rail: rail(), onCommitted, enableSidebarV2Persistence });

describe("studio ui config", () => {
  it("reads defaults at revision 0, then commits patches against the revision", async () => {
    const r = repo();
    expect(await r.get(alice, "sidebar")).toMatchObject({ revision: 0, groupBy: "workspace" });
    const first = await r.patch(alice, "sidebar", { baseRevision: 0, patch: { groupBy: "project" } });
    expect(first).toMatchObject({ status: "committed", config: { revision: 1, groupBy: "project" } });
    expect(await r.patch(alice, "sidebar", { baseRevision: 0, patch: { groupBy: "folder" } })).toEqual({ status: "conflict" });
    expect(await r.get(alice, "sidebar")).toMatchObject({ revision: 1, groupBy: "project" });
    expect(await r.get(bob, "sidebar")).toMatchObject({ revision: 0, groupBy: "workspace" });
  });

  it("lets exactly one of two first writers commit, and tells others only after commit", async () => {
    const committed = vi.fn();
    const r = repo(committed);
    const results = await Promise.all([
      r.patch(alice, "tabs", { baseRevision: 0, patch: { pinned: ["chat:a"] } }),
      r.patch(alice, "tabs", { baseRevision: 0, patch: { pinned: ["chat:b"] } }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(["committed", "conflict"]);
    expect(committed).toHaveBeenCalledTimes(1);
    expect(committed).toHaveBeenCalledWith(alice, "tabs", 1);
  });

  it("refuses an invalid patch and changes nothing", async () => {
    const r = repo();
    expect(await r.patch(alice, "statusbar", { baseRevision: 0, patch: { left: ["Bad Id!"] } })).toMatchObject({ status: "invalid" });
    expect(await r.get(alice, "statusbar")).toMatchObject({ revision: 0 });
  });

  it("undo restores the version before the latest change; reset restores defaults; both are new revisions", async () => {
    const r = repo();
    await r.patch(alice, "sidebar", { baseRevision: 0, patch: { groupBy: "project" } });
    await r.patch(alice, "sidebar", { baseRevision: 1, patch: { groupBy: "folder" } });
    expect(await r.undo(alice, "sidebar", { baseRevision: 2 })).toMatchObject({ status: "committed", config: { revision: 3, groupBy: "project" } });
    expect(await r.undo(alice, "sidebar", { baseRevision: 2 })).toEqual({ status: "conflict" });
    expect(await r.reset(alice, "sidebar", { baseRevision: 3 })).toMatchObject({ status: "committed", config: { revision: 4, groupBy: "workspace" } });
  });

  it("keeps at most the history limit per owner and surface", async () => {
    const r = repo();
    for (let revision = 0; revision < STUDIO_UI_HISTORY_LIMIT + 5; revision += 1) {
      await r.patch(alice, "sidebar", { baseRevision: revision, patch: { idleShelfDays: (revision % 30) + 1 } });
    }
    expect(await r.historySize(alice, "sidebar")).toBe(STUDIO_UI_HISTORY_LIMIT);
  });

  it("rolls back the sidebar revision and suppresses notification when history cannot be recorded", async () => {
    const notify = vi.fn();
    const r = repo(notify);
    const { createStudioUiHandlers } = await import("../../packages/platform/src/studio-ui/operations.js");
    const handlers = createStudioUiHandlers(r);
    await r.patch(alice, "sidebar", { baseRevision: 0, patch: { groupBy: "project" } });
    await sql`CREATE FUNCTION refuse_sidebar_history() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'history unavailable'; END $$`.execute(db.kysely);
    await sql`CREATE TRIGGER refuse_sidebar_history BEFORE INSERT ON studio_ui_config_history
      FOR EACH ROW WHEN (NEW.surface = 'sidebar' AND NEW.revision = 2)
      EXECUTE FUNCTION refuse_sidebar_history()`.execute(db.kysely);

    expect(await handlers.patch(alice, { surface: "sidebar", baseRevision: 1, patch: { groupBy: "folder" } }))
      .toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(await r.get(alice, "sidebar")).toMatchObject({ revision: 1, groupBy: "project" });
    expect(await r.historySize(alice, "sidebar")).toBe(2);
    expect(notify.mock.calls).toEqual([[alice, "sidebar", 1]]);
  });

  it.each(["missing", "unreadable"])("refuses sidebar undo with a %s prior revision", async (fault) => {
    const notify = vi.fn();
    const r = repo(notify);
    const { createStudioUiHandlers } = await import("../../packages/platform/src/studio-ui/operations.js");
    const handlers = createStudioUiHandlers(r);
    await r.patch(alice, "sidebar", { baseRevision: 0, patch: { groupBy: "project" } });
    await r.patch(alice, "sidebar", { baseRevision: 1, patch: { groupBy: "folder" } });
    if (fault === "missing") {
      await sql`DELETE FROM studio_ui_config_history WHERE owner = ${alice} AND surface = 'sidebar' AND revision = 1`.execute(db.kysely);
    } else {
      await sql`UPDATE studio_ui_config_history SET config = '{"version": 1}'::jsonb
        WHERE owner = ${alice} AND surface = 'sidebar' AND revision = 1`.execute(db.kysely);
    }

    expect(await handlers.undo(alice, { surface: "sidebar", baseRevision: 1 }))
      .toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(await handlers.undo(alice, { surface: "sidebar", baseRevision: 2 }))
      .toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(await r.get(alice, "sidebar")).toMatchObject({ revision: 2, groupBy: "folder" });
    expect(notify.mock.calls).toEqual([[alice, "sidebar", 1], [alice, "sidebar", 2]]);
  });

  it("serves the rail from the D66 record, so Customize the rail and agents agree", async () => {
    const r = repo();
    await rail().set(alice, { order: ["apps"], hidden: ["brain"], baseRevision: 0 });
    expect(await r.get(alice, "rail")).toEqual({ version: 1, revision: 1, order: ["apps"], hidden: ["brain"] });
    expect(await r.patch(alice, "rail", { baseRevision: 1, patch: { hidden: [] } })).toMatchObject({ status: "committed", config: { revision: 2, hidden: [] } });
    expect(await rail().get(alice)).toMatchObject({ revision: 2, order: ["apps"], hidden: [] });
    expect(await r.undo(alice, "rail", { baseRevision: 2 })).toMatchObject({ status: "committed", config: { revision: 3, hidden: ["brain"] } });
  });
});

describe("studio.ui operations", () => {
  it("serve get/patch/undo/reset for the session's owner, with conflict and invalid_request", async () => {
    const { registerStudioUiOperations } = await import("../../packages/platform/src/studio-ui/operations.js");
    const { clearPlatformOperationHandlers, platformOperationHandlerFor } = await import("../../packages/platform/src/public-api/operation-handlers.js");
    registerStudioUiOperations(repo());
    try {
      const owner = { clerkUserId: alice } as never;
      const patch = platformOperationHandlerFor("studio.ui.patch")!;
      expect(await patch(owner, { surface: "sidebar", baseRevision: 0, patch: { groupBy: "status" } })).toMatchObject({ ok: true, result: { revision: 1, groupBy: "status" } });
      expect(await patch(owner, { surface: "sidebar", baseRevision: 0, patch: { groupBy: "space" } })).toMatchObject({ ok: false, error: { code: "conflict" } });
      expect(await patch(owner, { surface: "sidebar", baseRevision: 1, patch: { nope: 1 } })).toMatchObject({ ok: false, error: { code: "invalid_request" } });
      expect(await platformOperationHandlerFor("studio.ui.undo")!(owner, { surface: "sidebar", baseRevision: 1 })).toMatchObject({ ok: true, result: { revision: 2, groupBy: "workspace" } });
      expect(await platformOperationHandlerFor("studio.ui.get")!({ clerkUserId: bob } as never, { surface: "sidebar" })).toMatchObject({ ok: true, result: { revision: 0 } });
    } finally {
      clearPlatformOperationHandlers();
    }
  });
});

describe("versioned sidebar configuration persistence", () => {
  const sections = [
    { kind: "pinned" },
    { kind: "custom", id: "deploys", title: "Deploys", filter: { computerIds: ["ssh:ci"] } },
    { kind: "live", hidden: true },
  ];

  it("reads historical v1 rows and undo snapshots at their stored revisions", async () => {
    const r = repo(undefined, () => true);
    await r.patch(alice, "sidebar", { baseRevision: 0, patch: { groupBy: "project" } });
    await r.patch(alice, "sidebar", { baseRevision: 1, patch: { groupBy: "folder", thenBy: "status" } });

    await sql`UPDATE studio_ui_config SET config = config - 'idleShelfDays'
      WHERE owner = ${alice} AND surface = 'sidebar'`.execute(db.kysely);
    await sql`UPDATE studio_ui_config_history SET config = config - 'thenBy' - 'idleShelfDays'
      WHERE owner = ${alice} AND surface = 'sidebar' AND revision = 1`.execute(db.kysely);
    expect(await r.get(alice, "sidebar")).toMatchObject({
      version: 1, revision: 2, groupBy: "folder", thenBy: "status", idleShelfDays: 7,
    });
    expect(await r.getSidebar(alice)).toMatchObject({
      version: 2, revision: 2, groupBy: "folder", thenBy: "status", idleShelfDays: 7,
    });
    expect(await r.undo(alice, "sidebar", { baseRevision: 2 })).toMatchObject({
      status: "committed", config: { version: 1, revision: 3, groupBy: "project", thenBy: "none", idleShelfDays: 7 },
    });
    expect(await r.patch(alice, "sidebar", { baseRevision: 2, patch: { thenBy: "folder" } })).toEqual({ status: "conflict" });
    expect(await r.patch(alice, "sidebar", { baseRevision: 3, patch: { thenBy: "folder" } }))
      .toMatchObject({ status: "committed", config: { version: 1, revision: 4, groupBy: "project", thenBy: "folder" } });
  });

  it("uses one revision and history while serving the exact legacy view", async () => {
    const notify = vi.fn();
    const r = repo(notify, () => true);
    await r.patch(alice, "sidebar", { baseRevision: 0, patch: { groupBy: "project" } });
    const v2 = await r.patchSidebar(alice, { baseRevision: 1, patch: { density: "compact", sections } }, 2);
    expect(v2).toMatchObject({ status: "committed", config: { version: 2, revision: 2, density: "compact", sections } });
    expect(await r.get(alice, "sidebar")).toEqual({
      version: 1, revision: 2, groupBy: "project", thenBy: "none", sections: [{ kind: "pinned" }, { kind: "live" }],
      decorations: { agentIcon: true, status: true, meta: true, badges: true, treeLines: true }, pins: [], favourites: [], idleShelfDays: 7,
    });
    expect(await r.undo(alice, "sidebar", { baseRevision: 2 })).toMatchObject({ status: "invalid" });
    expect(await r.reset(alice, "sidebar", { baseRevision: 2 })).toMatchObject({ status: "invalid" });
    expect(await r.patch(alice, "sidebar", { baseRevision: 1, patch: { sections: [] } })).toEqual({ status: "conflict" });
    expect(await r.patch(alice, "sidebar", { baseRevision: 2, patch: { sections: [] } })).toMatchObject({ status: "invalid" });
    expect(await r.patch(alice, "sidebar", { baseRevision: 2, patch: { idleShelfDays: 9 } }))
      .toMatchObject({ status: "committed", config: { version: 1, revision: 3, idleShelfDays: 9 } });
    expect(await r.getSidebar(alice)).toMatchObject({ version: 2, revision: 3, density: "compact", sections });
    expect(await r.undoSidebar(alice, { baseRevision: 3 }, 2))
      .toMatchObject({ status: "committed", config: { version: 2, revision: 4, density: "compact", idleShelfDays: 7, sections } });
    expect(await r.getSidebar(bob)).toMatchObject({ revision: 0, density: "comfortable" });
    expect(notify.mock.calls.map((call) => call[2])).toEqual([1, 2, 3, 4]);
  });

  it("leaves stored v1 rows and history intact while v2 persistence is disabled", async () => {
    const notify = vi.fn();
    const r = repo(notify);
    await r.patch(alice, "sidebar", { baseRevision: 0, patch: { groupBy: "project" } });
    expect(await r.patchSidebar(alice, { baseRevision: 0, patch: { sections } }, 2)).toEqual({ status: "conflict" });
    expect(await r.patchSidebar(alice, { baseRevision: 1, patch: { sections } }, 2)).toEqual({ status: "unavailable" });
    expect(await r.getSidebar(alice)).toMatchObject({ version: 2, revision: 1, groupBy: "project" });
    const { rows } = await sql<{ version: number }>`SELECT (config->>'version')::int AS version
      FROM studio_ui_config_history WHERE owner = ${alice} AND surface = 'sidebar' ORDER BY revision`.execute(db.kysely);
    expect(rows).toEqual([{ version: 1 }, { version: 1 }]);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("serves the version selected on each of the four existing owner operations", async () => {
    const { registerStudioUiOperations } = await import("../../packages/platform/src/studio-ui/operations.js");
    const { clearPlatformOperationHandlers, platformOperationHandlerFor } = await import("../../packages/platform/src/public-api/operation-handlers.js");
    const { studioUiResponseSchema } = await import("@matrix-os/contracts/public-api");
    registerStudioUiOperations(repo(undefined, () => true));
    try {
      const owner = { clerkUserId: alice } as never;
      const v2 = { surface: "sidebar", sidebarConfigVersion: 2 } as const;
      const legacy = { surface: "sidebar" } as const;
      const get = platformOperationHandlerFor("studio.ui.get")!;
      const patch = platformOperationHandlerFor("studio.ui.patch")!;
      const undo = platformOperationHandlerFor("studio.ui.undo")!;
      const reset = platformOperationHandlerFor("studio.ui.reset")!;
      expect(await get(owner, v2)).toMatchObject({ ok: true, result: { version: 2, revision: 0 } });
      expect(await patch(owner, { ...v2, baseRevision: 0, patch: { sections } }))
        .toMatchObject({ ok: true, result: { version: 2, revision: 1, sections } });
      const old = await get(owner, legacy);
      expect(old.ok && studioUiResponseSchema(legacy).safeParse(old.result).success).toBe(true);
      expect(await undo(owner, { ...v2, baseRevision: 1 })).toMatchObject({ ok: true, result: { version: 2, revision: 2 } });
      expect(await reset(owner, { ...v2, baseRevision: 2 })).toMatchObject({ ok: true, result: { version: 2, revision: 3 } });
    } finally {
      clearPlatformOperationHandlers();
    }
  });
});

// Same gap WS-15 found for attention (review of a19f8df91a): the owner's layout config and its history are account data.
describe("studio ui account data", () => {
  it("exports and erases only the owner's config and history, both tables together or neither", async () => {
    const { exportStudioUiOwner, eraseStudioUiOwner } = await import("../../packages/platform/src/studio-ui/account-data.js");
    const r = repo();
    await r.patch(alice, "sidebar", { baseRevision: 0, patch: { groupBy: "project" } });
    await r.patch(bob, "tabs", { baseRevision: 0, patch: { pinned: ["chat:b"] } });
    const exported = await exportStudioUiOwner(db.kysely as never, alice);
    expect(exported.configs).toEqual([expect.objectContaining({ surface: "sidebar", revision: 1 })]);
    expect(exported.history.map((row) => row.revision)).toEqual([0, 1]);
    await sql`CREATE FUNCTION refuse_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$`.execute(db.kysely);
    // The config is deleted second: its failure must roll back the history already deleted.
    await sql`CREATE TRIGGER refuse_config_delete BEFORE DELETE ON studio_ui_config FOR EACH ROW EXECUTE FUNCTION refuse_delete()`.execute(db.kysely);
    await expect(eraseStudioUiOwner(db.kysely as never, alice)).rejects.toThrow();
    const kept = await exportStudioUiOwner(db.kysely as never, alice);
    expect([kept.configs.length, kept.history.length]).toEqual([1, 2]);
    await sql`DROP TRIGGER refuse_config_delete ON studio_ui_config`.execute(db.kysely);
    await eraseStudioUiOwner(db.kysely as never, alice);
    expect(await exportStudioUiOwner(db.kysely as never, alice)).toEqual({ configs: [], history: [] });
    expect(await r.get(alice, "sidebar")).toMatchObject({ revision: 0 });
    expect((await exportStudioUiOwner(db.kysely as never, bob)).configs).toHaveLength(1);
  });
});
