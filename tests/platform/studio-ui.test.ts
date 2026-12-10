/**
 * Composable UI (Hamed 14:0x) on a real platform database. Outcomes: an owner reads defaults at
 * revision 0; patches commit revision-guarded (of two writers on one revision exactly one wins);
 * invalid patches change nothing; undo restores the version before the latest change; reset
 * restores defaults; history stays capped; the rail surface is the same record Customize the
 * rail writes (D66); one owner never reads another's config.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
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
const repo = (onCommitted?: (owner: string, surface: string, revision: number) => void) =>
  createStudioUiRepository(db.kysely as unknown as Kysely<StudioUiDatabase & StudioRailDatabase>, { rail: rail(), onCommitted });

describe("studio ui config", () => {
  it("reads defaults at revision 0, then commits patches against the revision", async () => {
    const r = repo();
    expect(await r.get(alice, "sidebar")).toMatchObject({ revision: 0, groupBy: "space" });
    const first = await r.patch(alice, "sidebar", { baseRevision: 0, patch: { groupBy: "project" } });
    expect(first).toMatchObject({ status: "committed", config: { revision: 1, groupBy: "project" } });
    expect(await r.patch(alice, "sidebar", { baseRevision: 0, patch: { groupBy: "folder" } })).toEqual({ status: "conflict" });
    expect(await r.get(alice, "sidebar")).toMatchObject({ revision: 1, groupBy: "project" });
    expect(await r.get(bob, "sidebar")).toMatchObject({ revision: 0, groupBy: "space" });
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
    expect(await r.reset(alice, "sidebar", { baseRevision: 3 })).toMatchObject({ status: "committed", config: { revision: 4, groupBy: "space" } });
  });

  it("keeps at most the history limit per owner and surface", async () => {
    const r = repo();
    for (let revision = 0; revision < STUDIO_UI_HISTORY_LIMIT + 5; revision += 1) {
      await r.patch(alice, "sidebar", { baseRevision: revision, patch: { idleShelfDays: (revision % 30) + 1 } });
    }
    expect(await r.historySize(alice, "sidebar")).toBe(STUDIO_UI_HISTORY_LIMIT);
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
      expect(await platformOperationHandlerFor("studio.ui.undo")!(owner, { surface: "sidebar", baseRevision: 1 })).toMatchObject({ ok: true, result: { revision: 2, groupBy: "space" } });
      expect(await platformOperationHandlerFor("studio.ui.get")!({ clerkUserId: bob } as never, { surface: "sidebar" })).toMatchObject({ ok: true, result: { revision: 0 } });
    } finally {
      clearPlatformOperationHandlers();
    }
  });
});
