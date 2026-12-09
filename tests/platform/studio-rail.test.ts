/**
 * D66 on a real platform database. Outcomes: an owner who never customized reads the defaults at
 * revision 0; of two first writes exactly one commits; a stale revision is a conflict and changes
 * nothing; other devices hear about a write only after it commits; one owner never reads or
 * erases another's rail; locked ids never persist.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import { createTestPlatformDb, destroyTestPlatformDb } from "./platform-db-test-helper.js";
import type { PlatformDB } from "../../packages/platform/src/db.js";
import { migrateStudioRail } from "../../packages/platform/src/studio-rail/migration.js";
import { createStudioRailRepository, type StudioRailDatabase } from "../../packages/platform/src/studio-rail/repository.js";
import { createStudioRailHandlers, registerStudioRailOperations } from "../../packages/platform/src/studio-rail/operations.js";
import { eraseStudioRailOwner, exportStudioRailOwner } from "../../packages/platform/src/studio-rail/account-data.js";
import { clearPlatformOperationHandlers, platformOperationHandlerFor } from "../../packages/platform/src/public-api/operation-handlers.js";
import { APP_OS_OPERATIONS } from "@matrix-os/contracts/app-os";

let db: PlatformDB;
const alice = "user_alice";
const bob = "user_bob";

beforeEach(async () => {
  ({ db } = await createTestPlatformDb());
  await migrateStudioRail(db.kysely as never);
});
afterEach(async () => {
  clearPlatformOperationHandlers();
  await destroyTestPlatformDb(db);
});

const repo = (onCommitted?: (owner: string, revision: number) => void) =>
  createStudioRailRepository(db.kysely as unknown as Kysely<StudioRailDatabase>, { onCommitted });

describe("studio_rail_preferences", () => {
  it("reads the defaults at revision 0 for an owner without a row", async () => {
    expect(await repo().get(alice)).toEqual({ version: 1, order: [], hidden: [], revision: 0 });
  });

  it("commits the first write at revision 1 and the next against it", async () => {
    const r = repo();
    expect(await r.set(alice, { order: ["apps", "team"], hidden: ["brain"], baseRevision: 0 }))
      .toEqual({ status: "committed", prefs: { version: 1, order: ["apps", "team"], hidden: ["brain"], revision: 1 } });
    expect(await r.set(alice, { order: [], hidden: [], baseRevision: 1 }))
      .toEqual({ status: "committed", prefs: { version: 1, order: [], hidden: [], revision: 2 } });
    expect((await r.get(alice)).revision).toBe(2);
  });

  it("of two first writes exactly one commits", async () => {
    const r = repo();
    const results = await Promise.all([
      r.set(alice, { order: ["apps"], hidden: [], baseRevision: 0 }),
      r.set(alice, { order: ["team"], hidden: [], baseRevision: 0 }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(["committed", "conflict"]);
    expect((await r.get(alice)).revision).toBe(1);
  });

  it("a stale revision is a conflict and leaves the row as it was", async () => {
    const r = repo();
    await r.set(alice, { order: ["apps"], hidden: [], baseRevision: 0 });
    await r.set(alice, { order: ["team"], hidden: [], baseRevision: 1 });
    expect(await r.set(alice, { order: ["brain"], hidden: [], baseRevision: 1 })).toEqual({ status: "conflict" });
    expect(await r.get(alice)).toMatchObject({ order: ["team"], revision: 2 });
  });

  it("notifies only after a commit, with the committed revision", async () => {
    const onCommitted = vi.fn();
    const r = repo(onCommitted);
    await r.set(alice, { order: [], hidden: ["apps"], baseRevision: 0 });
    await r.set(alice, { order: [], hidden: [], baseRevision: 0 });
    expect(onCommitted.mock.calls).toEqual([[alice, 1]]);
  });

  it("never stores Studio, More or Settings", async () => {
    const r = repo();
    await r.set(alice, { order: ["studio", "apps", "settings"], hidden: ["more", "settings", "team"], baseRevision: 0 });
    expect(await r.get(alice)).toMatchObject({ order: ["apps"], hidden: ["team"] });
  });

  it("keeps owners apart for read, export and erase", async () => {
    const r = repo();
    await r.set(alice, { order: ["apps"], hidden: [], baseRevision: 0 });
    await r.set(bob, { order: ["team"], hidden: [], baseRevision: 0 });
    expect((await r.get(bob)).order).toEqual(["team"]);
    await r.eraseOwner(alice);
    expect(await r.exportOwner(alice)).toBeNull();
    expect(await r.exportOwner(bob)).toMatchObject({ order: ["team"], revision: 1 });
  });
});

describe("account export and deletion", () => {
  it("exports and erases only the named owner's row", async () => {
    await repo().set(alice, { order: ["apps"], hidden: [], baseRevision: 0 });
    await repo().set(bob, { order: ["team"], hidden: [], baseRevision: 0 });
    expect(await exportStudioRailOwner(db.kysely as never, alice)).toMatchObject({ rail_order: ["apps"], revision: 1 });
    await eraseStudioRailOwner(db.kysely as never, alice);
    expect(await exportStudioRailOwner(db.kysely as never, alice)).toBeNull();
    expect(await exportStudioRailOwner(db.kysely as never, bob)).toMatchObject({ rail_order: ["team"] });
  });
});

describe("studio.rail operations", () => {
  it("are platform operations nothing but the owner's own hosts may call", () => {
    expect(APP_OS_OPERATIONS["studio.rail.get"].target).toBe("platform");
    expect(APP_OS_OPERATIONS["studio.rail.set"].target).toBe("platform");
  });

  it("serve the session owner and map a stale write to the conflict error", async () => {
    registerStudioRailOperations(repo());
    const owner = { clerkUserId: alice, flags: {} as never };
    const set = platformOperationHandlerFor("studio.rail.set")!;
    expect(await set(owner, { order: ["apps"], hidden: [], baseRevision: 0 })).toMatchObject({ ok: true, result: { revision: 1 } });
    expect(await set(owner, { order: [], hidden: [], baseRevision: 0 })).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(await platformOperationHandlerFor("studio.rail.get")!(owner, {})).toMatchObject({ ok: true, result: { order: ["apps"] } });
  });

  it("answer unavailable without the storage error when the database fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const handlers = createStudioRailHandlers({ get: async () => { throw new Error("connection refused at 10.0.0.1"); }, set: vi.fn() });
    const reply = await handlers.get(alice);
    expect(reply).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(JSON.stringify(reply)).not.toContain("10.0.0.1");
    warn.mockRestore();
  });
});
