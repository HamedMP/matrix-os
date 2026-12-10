// Computer identity store (Figma section 89; orchestrator decision A, Hamed 2026-12-10: computer icons editable,
// saved per computer). One row per owner and computer, revision-checked in the write itself. Faults caught: two
// writers both commit; a stale picker overwrites a newer choice; one owner reads or erases another's rows; a bad
// stored value blanks the list; storage errors leak to the client; unbounded rows per owner.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sql, type Kysely } from "kysely";
import { createTestPlatformDb, destroyTestPlatformDb } from "./platform-db-test-helper.js";
import type { PlatformDB } from "../../packages/platform/src/db.js";
import { migrateComputerIdentities } from "../../packages/platform/src/computer-identities/migration.js";
import { createComputerIdentityRepository, type ComputerIdentityDatabase } from "../../packages/platform/src/computer-identities/repository.js";
import { createComputerIdentityHandlers, registerComputerIdentityOperations } from "../../packages/platform/src/computer-identities/operations.js";
import { eraseComputerIdentitiesOwner, exportComputerIdentitiesOwner } from "../../packages/platform/src/computer-identities/account-data.js";
import { clearPlatformOperationHandlers, platformOperationHandlerFor } from "../../packages/platform/src/public-api/operation-handlers.js";
import { APP_OS_OPERATIONS } from "@matrix-os/contracts/app-os";
import { PUBLIC_API_BINDINGS } from "@matrix-os/contracts/public-api";
import { MAX_COMPUTER_IDENTITIES } from "@matrix-os/contracts/studio";

let db: PlatformDB;
const alice = "user_alice";
const bob = "user_bob";
const main = "computer:primary";
const node = "node:84a35041-c77f-4272-887c-bda44724ae09";

beforeEach(async () => {
  ({ db } = await createTestPlatformDb());
  await migrateComputerIdentities(db.kysely as never);
});
afterEach(async () => {
  clearPlatformOperationHandlers();
  await destroyTestPlatformDb(db);
});

const repo = () => createComputerIdentityRepository(db.kysely as unknown as Kysely<ComputerIdentityDatabase>);

describe("computer_identities", () => {
  it("lists nothing for an owner who changed nothing (every computer keeps its default)", async () => {
    expect(await repo().list(alice)).toEqual([]);
  });

  it("commits the first choice at revision 1 and the next against it", async () => {
    const r = repo();
    expect(await r.set(alice, { computerId: main, identity: { color: "cyan", emoji: "🦊" }, baseRevision: 0 }))
      .toEqual({ status: "committed", state: { computerId: main, identity: { color: "cyan", emoji: "🦊" }, revision: 1 } });
    expect(await r.set(alice, { computerId: main, identity: { color: "cyan", icon: "server" }, baseRevision: 1 }))
      .toMatchObject({ status: "committed", state: { identity: { color: "cyan", icon: "server" }, revision: 2 } });
    expect(await r.list(alice)).toEqual([{ computerId: main, identity: { color: "cyan", icon: "server" }, revision: 2 }]);
  });

  it("of two first choices for one computer exactly one commits", async () => {
    const r = repo();
    const results = await Promise.all([
      r.set(alice, { computerId: node, identity: { color: "pink", emoji: "🐙" }, baseRevision: 0 }),
      r.set(alice, { computerId: node, identity: { color: "lime", emoji: "🐸" }, baseRevision: 0 }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(["committed", "conflict"]);
    expect(await r.list(alice)).toHaveLength(1);
  });

  it("a stale revision is a conflict and leaves the choice as it was", async () => {
    const r = repo();
    await r.set(alice, { computerId: main, identity: { color: "cyan", emoji: "🦊" }, baseRevision: 0 });
    await r.set(alice, { computerId: main, identity: { color: "pink", emoji: "🦊" }, baseRevision: 1 });
    expect(await r.set(alice, { computerId: main, identity: { color: "lime", emoji: "🐸" }, baseRevision: 1 })).toEqual({ status: "conflict" });
    expect(await r.list(alice)).toEqual([{ computerId: main, identity: { color: "pink", emoji: "🦊" }, revision: 2 }]);
  });

  it("Auto restores the default by removing the row, against the revision read", async () => {
    const r = repo();
    await r.set(alice, { computerId: main, identity: { color: "cyan", emoji: "🦊" }, baseRevision: 0 });
    expect(await r.set(alice, { computerId: main, identity: null, baseRevision: 0 })).toEqual({ status: "conflict" });
    expect(await r.set(alice, { computerId: main, identity: null, baseRevision: 1 }))
      .toEqual({ status: "committed", state: { computerId: main, identity: null, revision: 0 } });
    expect(await r.list(alice)).toEqual([]);
    // Auto on a computer that already has its default is a no-op, not an error.
    expect(await r.set(alice, { computerId: main, identity: null, baseRevision: 0 }))
      .toEqual({ status: "committed", state: { computerId: main, identity: null, revision: 0 } });
  });

  it(`refuses a new computer beyond ${MAX_COMPUTER_IDENTITIES} per owner, and still updates existing ones`, async () => {
    await sql`INSERT INTO computer_identities (owner, computer_id, color, emoji, icon, revision, updated_at)
      SELECT ${alice}, 'ssh:m' || i, 'slate', '🐇', NULL, 1, now() FROM generate_series(1, ${MAX_COMPUTER_IDENTITIES}) AS i`.execute(db.kysely);
    const r = repo();
    expect(await r.set(alice, { computerId: main, identity: { color: "cyan", emoji: "🦊" }, baseRevision: 0 })).toEqual({ status: "limit" });
    expect(await r.set(alice, { computerId: "ssh:m1", identity: { color: "cyan", emoji: "🦊" }, baseRevision: 1 }))
      .toMatchObject({ status: "committed" });
    expect(await r.set(bob, { computerId: main, identity: { color: "cyan", emoji: "🦊" }, baseRevision: 0 })).toMatchObject({ status: "committed" });
  });

  it("drops a stored row it can't read instead of failing the whole list", async () => {
    await sql`INSERT INTO computer_identities (owner, computer_id, color, emoji, icon, revision, updated_at)
      VALUES (${alice}, ${main}, 'mauve', '🐇', NULL, 1, now()), (${alice}, ${node}, 'pink', '🐙', NULL, 1, now())`.execute(db.kysely);
    expect(await repo().list(alice)).toEqual([{ computerId: node, identity: { color: "pink", emoji: "🐙" }, revision: 1 }]);
  });

  it("keeps owners apart for list, export and erase", async () => {
    const r = repo();
    await r.set(alice, { computerId: main, identity: { color: "cyan", emoji: "🦊" }, baseRevision: 0 });
    await r.set(bob, { computerId: main, identity: { color: "pink", emoji: "🐙" }, baseRevision: 0 });
    expect(await r.list(bob)).toEqual([{ computerId: main, identity: { color: "pink", emoji: "🐙" }, revision: 1 }]);
    expect(await exportComputerIdentitiesOwner(db.kysely as never, alice)).toEqual([
      expect.objectContaining({ computer_id: main, color: "cyan", emoji: "🦊", icon: null, revision: 1 }),
    ]);
    await eraseComputerIdentitiesOwner(db.kysely as never, alice);
    expect(await r.list(alice)).toEqual([]);
    expect(await r.list(bob)).toHaveLength(1);
  });
});

describe("computers.identity operations", () => {
  it("are platform operations only the owner's own Studio hosts may call", () => {
    for (const name of ["computers.identity.list", "computers.identity.set"] as const) {
      expect(APP_OS_OPERATIONS[name].target).toBe("platform");
      expect(PUBLIC_API_BINDINGS[name].grantableTo).toEqual([]);
    }
    expect(APP_OS_OPERATIONS["computers.identity.set"].input.safeParse({ computerId: "local", identity: null, baseRevision: 0 }).success).toBe(false);
    expect(APP_OS_OPERATIONS["computers.identity.set"].input.safeParse({ computerId: main, identity: { color: "cyan", emoji: "💣" }, baseRevision: 0 }).success).toBe(false);
    expect(APP_OS_OPERATIONS["computers.identity.set"].input.safeParse({ computerId: main, identity: { color: "cyan", emoji: "🦊", icon: "cpu" }, baseRevision: 0 }).success).toBe(false);
  });

  it("serve the session owner, map a stale write to conflict and a full store to too_large", async () => {
    registerComputerIdentityOperations(repo());
    const owner = { clerkUserId: alice, flags: {} as never };
    const set = platformOperationHandlerFor("computers.identity.set")!;
    expect(await set(owner, { computerId: main, identity: { color: "cyan", emoji: "🦊" }, baseRevision: 0 })).toMatchObject({ ok: true, result: { revision: 1 } });
    expect(await set(owner, { computerId: main, identity: { color: "lime", emoji: "🐸" }, baseRevision: 0 })).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(await platformOperationHandlerFor("computers.identity.list")!(owner, {}))
      .toMatchObject({ ok: true, result: { items: [{ computerId: main, identity: { color: "cyan", emoji: "🦊" } }] } });
    const handlers = createComputerIdentityHandlers({ list: vi.fn(), set: async () => ({ status: "limit" }) });
    expect(await handlers.set(alice, { computerId: node, identity: { color: "cyan", emoji: "🦊" }, baseRevision: 0 }))
      .toMatchObject({ ok: false, error: { code: "too_large" } });
  });

  it("answer unavailable without the storage error when the database fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const handlers = createComputerIdentityHandlers({ list: async () => { throw new Error("connection refused at 10.0.0.1"); }, set: vi.fn() });
    const reply = await handlers.list(alice);
    expect(reply).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(JSON.stringify(reply)).not.toContain("10.0.0.1");
    warn.mockRestore();
  });
});
