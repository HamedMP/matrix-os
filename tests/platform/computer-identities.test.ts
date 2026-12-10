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
      .toEqual({ status: "committed", state: { computerId: main, identity: { color: "cyan", emoji: "🦊" }, name: null, revision: 1 } });
    expect(await r.set(alice, { computerId: main, identity: { color: "cyan", icon: "server" }, baseRevision: 1 }))
      .toMatchObject({ status: "committed", state: { identity: { color: "cyan", icon: "server" }, revision: 2 } });
    expect(await r.list(alice)).toEqual([{ computerId: main, identity: { color: "cyan", icon: "server" }, name: null, revision: 2 }]);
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
    expect(await r.list(alice)).toEqual([{ computerId: main, identity: { color: "pink", emoji: "🦊" }, name: null, revision: 2 }]);
  });

  // WS-15 P1: a reset must never reuse a revision, or a write read before it lands after it.
  it("Auto restores the default at a new revision, kept so the next write names it", async () => {
    const r = repo();
    await r.set(alice, { computerId: main, identity: { color: "cyan", emoji: "🦊" }, baseRevision: 0 });
    expect(await r.set(alice, { computerId: main, identity: null, baseRevision: 0 })).toEqual({ status: "conflict" });
    expect(await r.set(alice, { computerId: main, identity: null, baseRevision: 1 }))
      .toEqual({ status: "committed", state: { computerId: main, identity: null, name: null, revision: 2 } });
    expect(await r.list(alice)).toEqual([{ computerId: main, identity: null, name: null, revision: 2 }]);
    expect(await r.set(alice, { computerId: main, identity: { color: "pink", emoji: "🐙" }, baseRevision: 2 }))
      .toMatchObject({ status: "committed", state: { revision: 3 } });
    // Auto on a computer that never had a choice stores nothing.
    expect(await r.set(alice, { computerId: node, identity: null, baseRevision: 0 }))
      .toEqual({ status: "committed", state: { computerId: node, identity: null, name: null, revision: 0 } });
    expect(await r.list(alice)).toHaveLength(1);
  });

  it("refuses an edit read before a reset once a newer choice is saved", async () => {
    const r = repo();
    await r.set(alice, { computerId: main, identity: { color: "cyan", emoji: "🦊" }, baseRevision: 0 });
    // Another client read revision 1 and keeps its picker open.
    await r.set(alice, { computerId: main, identity: null, baseRevision: 1 });
    await r.set(alice, { computerId: main, identity: { color: "pink", emoji: "🐙" }, baseRevision: 2 });
    expect(await r.set(alice, { computerId: main, identity: { color: "lime", emoji: "🐸" }, baseRevision: 1 })).toEqual({ status: "conflict" });
    expect(await r.list(alice)).toEqual([{ computerId: main, identity: { color: "pink", emoji: "🐙" }, name: null, revision: 3 }]);
  });

  it("refuses a delayed first choice after another client chose and reset", async () => {
    const r = repo();
    await r.set(alice, { computerId: main, identity: { color: "cyan", emoji: "🦊" }, baseRevision: 0 });
    await r.set(alice, { computerId: main, identity: null, baseRevision: 1 });
    expect(await r.set(alice, { computerId: main, identity: { color: "lime", emoji: "🐸" }, baseRevision: 0 })).toEqual({ status: "conflict" });
    expect(await r.list(alice)).toEqual([{ computerId: main, identity: null, name: null, revision: 2 }]);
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

  it("keeps the cap exact when first choices on different computers race (t22n)", async () => {
    await sql`INSERT INTO computer_identities (owner, computer_id, color, emoji, icon, revision, updated_at)
      SELECT ${alice}, 'ssh:m' || i, 'slate', '🐇', NULL, 1, now() FROM generate_series(1, ${MAX_COMPUTER_IDENTITIES - 1}) AS i`.execute(db.kysely);
    const r = repo();
    const results = await Promise.all([main, node].map((computerId) => r.set(alice, { computerId, identity: { color: "cyan", emoji: "🦊" }, baseRevision: 0 })));
    expect(results.map((result) => result.status).sort()).toEqual(["committed", "limit"]);
    const count = await sql<{ n: number }>`SELECT count(*)::int AS n FROM computer_identities WHERE owner = ${alice}`.execute(db.kysely);
    expect(count.rows[0]!.n).toBe(MAX_COMPUTER_IDENTITIES);
  });

  it("drops a stored row it can't read instead of failing the whole list", async () => {
    await sql`INSERT INTO computer_identities (owner, computer_id, color, emoji, icon, revision, updated_at)
      VALUES (${alice}, ${main}, 'mauve', '🐇', NULL, 1, now()), (${alice}, ${node}, 'pink', '🐙', NULL, 1, now())`.execute(db.kysely);
    expect(await repo().list(alice)).toEqual([{ computerId: node, identity: { color: "pink", emoji: "🐙" }, name: null, revision: 1 }]);
  });

  it("keeps owners apart for list, export and erase", async () => {
    const r = repo();
    await r.set(alice, { computerId: main, identity: { color: "cyan", emoji: "🦊" }, baseRevision: 0 });
    await r.set(bob, { computerId: main, identity: { color: "pink", emoji: "🐙" }, baseRevision: 0 });
    expect(await r.list(bob)).toEqual([{ computerId: main, identity: { color: "pink", emoji: "🐙" }, name: null, revision: 1 }]);
    expect(await exportComputerIdentitiesOwner(db.kysely as never, alice)).toEqual([
      expect.objectContaining({ computer_id: main, color: "cyan", emoji: "🦊", icon: null, name: null, revision: 1 }),
    ]);
    await eraseComputerIdentitiesOwner(db.kysely as never, alice);
    expect(await r.list(alice)).toEqual([]);
    expect(await r.list(bob)).toHaveLength(1);
  });
});

// WS-15 P2: the store's own migration scope on the real startup path, and a gen-1 table upgraded in place.
// Hamed (2026-12-10): computer names are easy to change and stored with the identity (owner-global, synced).
describe("computer names", () => {
  it("stores a name on its own, next to an icon, and keeps each when the other changes", async () => {
    const r = repo();
    expect(await r.set(alice, { computerId: main, name: "Build box", baseRevision: 0 }))
      .toEqual({ status: "committed", state: { computerId: main, identity: null, name: "Build box", revision: 1 } });
    expect(await r.set(alice, { computerId: main, identity: { color: "cyan", emoji: "🦊" }, baseRevision: 1 }))
      .toEqual({ status: "committed", state: { computerId: main, identity: { color: "cyan", emoji: "🦊" }, name: "Build box", revision: 2 } });
    // Auto restores the icon's default and keeps the name; clearing the name keeps the icon.
    expect(await r.set(alice, { computerId: main, identity: null, baseRevision: 2 })).toMatchObject({ state: { identity: null, name: "Build box", revision: 3 } });
    await r.set(alice, { computerId: main, identity: { color: "pink", icon: "server" }, baseRevision: 3 });
    expect(await r.set(alice, { computerId: main, name: null, baseRevision: 4 })).toMatchObject({ state: { identity: { color: "pink", icon: "server" }, name: null, revision: 5 } });
    expect(await r.list(alice)).toEqual([{ computerId: main, identity: { color: "pink", icon: "server" }, name: null, revision: 5 }]);
  });

  it("trims names and refuses blank, overlong or control-character ones, and a write that changes nothing", () => {
    const input = APP_OS_OPERATIONS["computers.identity.named.set"].input;
    expect(input.parse({ computerId: main, name: "  Lab  ", baseRevision: 0 })).toMatchObject({ name: "Lab" });
    for (const name of ["", "   ", "x".repeat(65), "Evil\u001b[2J", "a\nb"]) {
      expect(input.safeParse({ computerId: main, name, baseRevision: 0 }).success).toBe(false);
    }
    expect(input.safeParse({ computerId: main, baseRevision: 0 }).success).toBe(false);
  });
});

// WS-15 P1 on 9124350042: released clients parse computers.identity.list/.set strictly, so the new platform answers
// them in their released shapes (no name) and names travel only on computers.identity.named.*.
// Hamed 16:2x: the owner picks the theme for default computer names in Settings › Computers; stored once per owner.
describe("computer name theme", () => {
  it("defaults to plants at revision 0, saves against the revision read, and keeps owners apart", async () => {
    const r = repo();
    expect(await r.getTheme(alice)).toEqual({ theme: "plants", revision: 0 });
    expect(await r.setTheme(alice, { theme: "sky", baseRevision: 0 })).toEqual({ status: "committed", state: { theme: "sky", revision: 1 } });
    expect(await r.setTheme(alice, { theme: "places", baseRevision: 0 })).toEqual({ status: "conflict" });
    expect(await r.setTheme(alice, { theme: "places", baseRevision: 1 })).toEqual({ status: "committed", state: { theme: "places", revision: 2 } });
    expect(await r.getTheme(bob)).toEqual({ theme: "plants", revision: 0 });
    expect(APP_OS_OPERATIONS["computers.identity.theme.set"].input.safeParse({ theme: "cars", baseRevision: 0 }).success).toBe(false);
    expect(PUBLIC_API_BINDINGS["computers.identity.theme.set"].grantableTo).toEqual([]);
    await eraseComputerIdentitiesOwner(db.kysely as never, alice);
    expect(await r.getTheme(alice)).toEqual({ theme: "plants", revision: 0 });
  });

  it("is served to the session owner through the operations", async () => {
    registerComputerIdentityOperations(repo());
    const owner = { clerkUserId: alice, flags: {} as never };
    expect(await platformOperationHandlerFor("computers.identity.theme.set")!(owner, { theme: "sky", baseRevision: 0 })).toEqual({ ok: true, result: { theme: "sky", revision: 1 } });
    expect(await platformOperationHandlerFor("computers.identity.theme.get")!(owner, {})).toEqual({ ok: true, result: { theme: "sky", revision: 1 } });
    expect(await platformOperationHandlerFor("computers.identity.theme.set")!(owner, { theme: "places", baseRevision: 0 })).toMatchObject({ ok: false, error: { code: "conflict" } });
  });
});

// WS-15 P1 on f4cd79e84c: account erase deletes from two owner tables; a failure on the second must not leave the
// first committed, whatever executor the deletion adapter passes.
describe("account erase", () => {
  it("removes both owner tables together, or neither", async () => {
    const r = repo();
    await r.set(alice, { computerId: main, identity: { color: "cyan", emoji: "🦊" }, baseRevision: 0 });
    await r.setTheme(alice, { theme: "sky", baseRevision: 0 });
    await sql`CREATE FUNCTION refuse_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$`.execute(db.kysely);
    await sql`CREATE TRIGGER refuse_settings_delete BEFORE DELETE ON computer_identity_settings FOR EACH ROW EXECUTE FUNCTION refuse_delete()`.execute(db.kysely);
    await expect(eraseComputerIdentitiesOwner(db.kysely as never, alice)).rejects.toThrow();
    expect(await r.list(alice)).toHaveLength(1);
    await sql`DROP TRIGGER refuse_settings_delete ON computer_identity_settings`.execute(db.kysely);
    await eraseComputerIdentitiesOwner(db.kysely as never, alice);
    expect(await r.list(alice)).toEqual([]);
    expect(await r.getTheme(alice)).toEqual({ theme: "plants", revision: 0 });
  });
});

describe("mixed releases", () => {
  it("answers released clients in the released shapes and leaves a stored name as it is", async () => {
    const r = repo();
    await r.set(alice, { computerId: main, identity: { color: "cyan", emoji: "🦊" }, name: "Build box", baseRevision: 0 });
    registerComputerIdentityOperations(r);
    const owner = { clerkUserId: alice, flags: {} as never };
    const listed = await platformOperationHandlerFor("computers.identity.list")!(owner, {});
    expect(listed).toEqual({ ok: true, result: { items: [{ computerId: main, identity: { color: "cyan", emoji: "🦊" }, revision: 1 }] } });
    expect(APP_OS_OPERATIONS["computers.identity.list"].output.safeParse((listed as { result: unknown }).result).success).toBe(true);
    const ack = await platformOperationHandlerFor("computers.identity.set")!(owner, { computerId: main, identity: { color: "pink", emoji: "🐙" }, baseRevision: 1 });
    expect(ack).toEqual({ ok: true, result: { computerId: main, identity: { color: "pink", emoji: "🐙" }, revision: 2 } });
    expect(APP_OS_OPERATIONS["computers.identity.set"].output.safeParse((ack as { result: unknown }).result).success).toBe(true);
    expect(await platformOperationHandlerFor("computers.identity.named.list")!(owner, {}))
      .toEqual({ ok: true, result: { items: [{ computerId: main, identity: { color: "pink", emoji: "🐙" }, name: "Build box", revision: 2 }] } });
    // The released write shape still refuses a name.
    expect(APP_OS_OPERATIONS["computers.identity.set"].input.safeParse({ computerId: main, identity: null, name: "x", baseRevision: 2 }).success).toBe(false);
  });
});

describe("computer-identities migration", () => {
  it("is created by platform startup under its own marker, and a restart moves no marker", async () => {
    const { runPlatformStartupMigrations } = await import("../../packages/platform/src/database/run-migrations.js");
    const { COMPUTER_IDENTITIES_SCHEMA_REVISION } = await import("../../packages/platform/src/computer-identities/migration.js");
    const markers = async () => (await sql<{ scope: string; generation: number; fingerprint: string; applied_at: Date }>`
      SELECT scope, generation, fingerprint, applied_at FROM platform_schema_revisions ORDER BY scope`.execute(db.kysely)).rows;
    const before = await markers();
    expect(before.find((row) => row.scope === "computer-identities"))
      .toMatchObject({ generation: COMPUTER_IDENTITIES_SCHEMA_REVISION.generation, fingerprint: COMPUTER_IDENTITIES_SCHEMA_REVISION.fingerprint });
    await runPlatformStartupMigrations(db.kysely as never);
    expect(await markers()).toEqual(before);
  });

  it("upgrades a gen-1 table in place so a reset can be kept", async () => {
    await sql`DROP TABLE computer_identities`.execute(db.kysely);
    await sql`CREATE TABLE computer_identities (owner TEXT NOT NULL, computer_id TEXT NOT NULL CHECK (char_length(computer_id) BETWEEN 1 AND 72),
      color TEXT NOT NULL CHECK (char_length(color) <= 16), emoji TEXT CHECK (char_length(emoji) <= 16), icon TEXT CHECK (char_length(icon) <= 16),
      revision INTEGER NOT NULL CHECK (revision > 0), updated_at TIMESTAMPTZ NOT NULL, PRIMARY KEY (owner, computer_id),
      CHECK ((emoji IS NULL) <> (icon IS NULL)))`.execute(db.kysely);
    await sql`INSERT INTO computer_identities VALUES (${alice}, ${main}, 'cyan', '🦊', NULL, 1, now())`.execute(db.kysely);
    await migrateComputerIdentities(db.kysely as never);
    await migrateComputerIdentities(db.kysely as never);
    const r = repo();
    expect(await r.set(alice, { computerId: main, identity: null, baseRevision: 1 })).toMatchObject({ status: "committed", state: { revision: 2 } });
    // Gen 3: the upgraded table holds names too.
    expect(await r.set(alice, { computerId: main, name: "Build box", baseRevision: 2 })).toMatchObject({ state: { name: "Build box", revision: 3 } });
    await expect(sql`INSERT INTO computer_identities (owner, computer_id, color, emoji, icon, revision, updated_at) VALUES (${alice}, ${node}, 'cyan', NULL, NULL, 1, now())`.execute(db.kysely))
      .rejects.toMatchObject({ code: "23514" });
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
