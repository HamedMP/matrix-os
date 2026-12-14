import { sql } from "kysely";
import type { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  applyOwnerIdentityRekey,
  isOwnerIdentityColumn,
  readOwnerIdentityRekey,
  rekeyOwnerIdentity,
} from "../../packages/gateway/src/startup/owner-identity-rekey.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";

// Greptile P1 (#3563 at 2dedb2526b): connecting an existing self-host install
// switches MATRIX_USER_ID from self-host-<handle> to the enrolled account, and
// every owner-scoped record saved before the switch disappears from view.
const previous = "self-host-matrix";
const current = "user_2abcDEF";
const ids = { previous, current };

describe("owner identity rekey after connecting a computer", () => {
  let pglite: InstanceType<typeof KyselyPGlite>;
  let repository: ChatRepository;

  beforeEach(async () => {
    pglite = await createTestPGlite();
    repository = new ChatRepository(pglite.dialect);
    await repository.bootstrap();
  });

  afterEach(async () => {
    await repository.kysely.destroy();
  });

  it("shows the chats saved before connecting to the enrolled account", async () => {
    await repository.create({ type: "personal", ownerId: previous }, { id: "chat_before", clientRequestId: "req_before", title: "Before connecting" });
    const before = await repository.list({ type: "personal", ownerId: current }, { limit: 10 });
    expect(before.items).toHaveLength(0);

    const result = await rekeyOwnerIdentity(repository.kysely, ids);

    expect(result.status).toBe("done");
    expect(result.movedRows).toBeGreaterThan(0);
    const after = await repository.list({ type: "personal", ownerId: current }, { limit: 10 });
    expect(after.items.map(record => record.chat.id)).toEqual(["chat_before"]);
    expect((await repository.list({ type: "personal", ownerId: previous }, { limit: 10 })).items).toHaveLength(0);
  });

  it("moves the id in identity columns of every schema and leaves other values alone", async () => {
    await sql`CREATE SCHEMA app_notes`.execute(repository.kysely);
    await sql`CREATE TABLE app_notes.notes (id serial PRIMARY KEY, author_id text, author text, body text, tags text[])`.execute(repository.kysely);
    await sql`INSERT INTO app_notes.notes (author_id, author, body, tags) VALUES (${previous}, ${previous}, ${`by ${previous}`}, ARRAY[${previous}])`.execute(repository.kysely);

    await rekeyOwnerIdentity(repository.kysely, ids);

    const rows = await sql<{ author_id: string; author: string; body: string; tags: string[] }>`SELECT author_id, author, body, tags FROM app_notes.notes`.execute(repository.kysely);
    // Only id references move: a free-text author name, free text and arrays stay.
    expect(rows.rows).toEqual([{ author_id: current, author: previous, body: `by ${previous}`, tags: [previous] }]);
  });

  // Greptile P1 (#3563 at a671d1b5ef): owner content that happens to equal the
  // old id is not an identity reference and must not change.
  it("leaves saved content alone even when it equals the old id", async () => {
    await repository.create({ type: "personal", ownerId: previous }, { id: "chat_titled", clientRequestId: "req_titled", title: previous });
    await sql`CREATE TABLE app_values (id serial PRIMARY KEY, owner_id text, value text, external_user_id text, owner_identity_label text, created_by text)`.execute(repository.kysely);
    await sql`INSERT INTO app_values (owner_id, value, external_user_id, owner_identity_label, created_by)
      VALUES (${previous}, ${previous}, ${previous}, ${previous}, ${previous})`.execute(repository.kysely);

    await rekeyOwnerIdentity(repository.kysely, ids);

    const chats = (await repository.list({ type: "personal", ownerId: current }, { limit: 10 })).items;
    expect(chats.map(record => [record.chat.id, record.chat.title])).toEqual([["chat_titled", previous]]);
    const values = await sql`SELECT owner_id, value, external_user_id, owner_identity_label, created_by FROM app_values`.execute(repository.kysely);
    expect(values.rows).toEqual([{ owner_id: current, value: previous, external_user_id: previous, owner_identity_label: previous, created_by: current }]);
  });

  it("runs once per identity change", async () => {
    await repository.create({ type: "personal", ownerId: previous }, { id: "chat_once", clientRequestId: "req_once", title: "Once" });
    expect((await rekeyOwnerIdentity(repository.kysely, ids)).status).toBe("done");
    await sql`CREATE TABLE later_rows (owner_id text)`.execute(repository.kysely);
    await sql`INSERT INTO later_rows VALUES (${previous})`.execute(repository.kysely);

    expect((await rekeyOwnerIdentity(repository.kysely, ids)).status).toBe("already-done");
    const later = await sql<{ owner_id: string }>`SELECT owner_id FROM later_rows`.execute(repository.kysely);
    expect(later.rows).toEqual([{ owner_id: previous }]);
  });

  it("keeps a column whose rows would collide with the enrolled account's, and moves the rest", async () => {
    await sql`CREATE TABLE owner_settings (owner_id text PRIMARY KEY, theme text)`.execute(repository.kysely);
    await sql`INSERT INTO owner_settings VALUES (${previous}, 'dark'), (${current}, 'light')`.execute(repository.kysely);
    await repository.create({ type: "personal", ownerId: previous }, { id: "chat_kept", clientRequestId: "req_kept", title: "Kept" });

    const result = await rekeyOwnerIdentity(repository.kysely, ids);

    expect(result.status).toBe("done");
    expect(result.skippedColumns).toContain("public.owner_settings.owner_id");
    const settings = await sql<{ owner_id: string; theme: string }>`SELECT owner_id, theme FROM owner_settings ORDER BY owner_id`.execute(repository.kysely);
    expect(settings.rows).toEqual([{ owner_id: previous, theme: "dark" }, { owner_id: current, theme: "light" }]);
    expect((await repository.list({ type: "personal", ownerId: current }, { limit: 10 })).items.map(record => record.chat.id)).toEqual(["chat_kept"]);
  });

  it("leaves everything unchanged when a non-conflict error aborts the move", async () => {
    await repository.create({ type: "personal", ownerId: previous }, { id: "chat_safe", clientRequestId: "req_safe", title: "Safe" });
    await sql`CREATE TABLE broken (owner_id text)`.execute(repository.kysely);
    await sql`INSERT INTO broken VALUES (${previous})`.execute(repository.kysely);
    await sql`CREATE FUNCTION broken_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'disk gone' USING ERRCODE = '58030'; END $$`.execute(repository.kysely);
    await sql`CREATE TRIGGER broken_fail BEFORE UPDATE ON broken FOR EACH ROW EXECUTE FUNCTION broken_fail()`.execute(repository.kysely);

    await expect(rekeyOwnerIdentity(repository.kysely, ids)).rejects.toThrow();

    expect((await repository.list({ type: "personal", ownerId: previous }, { limit: 10 })).items.map(record => record.chat.id)).toEqual(["chat_safe"]);
    await sql`DROP TRIGGER broken_fail ON broken`.execute(repository.kysely);
    expect((await rekeyOwnerIdentity(repository.kysely, ids)).status).toBe("done");
  });
});

describe("identity columns", () => {
  it("covers owner, actor, principal and author references and nothing else", () => {
    for (const column of ["owner_id", "executing_owner_id", "user_id", "principal_id", "actor_id", "requesting_actor_id",
      "granted_by_actor_id", "author_id", "created_by", "requested_by", "invited_by"]) {
      expect(isOwnerIdentityColumn(column), column).toBe(true);
    }
    for (const column of ["title", "value", "external_user_id", "owner_type", "owner_scope", "owner_identity_label",
      "authority_runtime_id", "actor_request_id", "membership_mode", "body", "author", "owner", "actor", "user"]) {
      expect(isOwnerIdentityColumn(column), column).toBe(false);
    }
  });
});

describe("reading the identity change from the environment", () => {
  it("rekeys only from the standalone self-host id to a different account", () => {
    expect(readOwnerIdentityRekey({ MATRIX_PREVIOUS_USER_ID: previous, MATRIX_USER_ID: current })).toEqual(ids);
    expect(readOwnerIdentityRekey({ MATRIX_USER_ID: current })).toBeNull();
    expect(readOwnerIdentityRekey({ MATRIX_PREVIOUS_USER_ID: previous, MATRIX_USER_ID: previous })).toBeNull();
    // Moving one account's records to another account is not an identity repair.
    expect(readOwnerIdentityRekey({ MATRIX_PREVIOUS_USER_ID: "user_other", MATRIX_USER_ID: current })).toBeNull();
    expect(readOwnerIdentityRekey({ MATRIX_PREVIOUS_USER_ID: "self-host-x'; DROP", MATRIX_USER_ID: current })).toBeNull();
    expect(readOwnerIdentityRekey({ MATRIX_PREVIOUS_USER_ID: previous, MATRIX_USER_ID: "bad id" })).toBeNull();
  });
});

describe("gateway startup", () => {
  it("moves the records once on start and keeps starting when the move fails", async () => {
    const pglite = await createTestPGlite();
    const repository = new ChatRepository(pglite.dialect);
    await repository.bootstrap();
    try {
      await repository.create({ type: "personal", ownerId: previous }, { id: "chat_start", clientRequestId: "req_start", title: "Start" });
      const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      const env = { MATRIX_PREVIOUS_USER_ID: previous, MATRIX_USER_ID: current };
      expect(await applyOwnerIdentityRekey(repository.kysely, {}, log)).toBeNull();
      expect((await applyOwnerIdentityRekey(repository.kysely, env, log))?.status).toBe("done");
      expect(log.info).toHaveBeenCalledWith(expect.stringContaining("moved"));
      expect((await repository.list({ type: "personal", ownerId: current }, { limit: 10 })).items.map(record => record.chat.id)).toEqual(["chat_start"]);

      const failing = { transaction: () => { throw Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }); } };
      expect(await applyOwnerIdentityRekey(failing as never, { ...env, MATRIX_USER_ID: "user_other" }, log)).toBeNull();
      expect(log.error).toHaveBeenCalledWith(expect.stringContaining("retrying on the next start"), expect.any(Error));
    } finally {
      await repository.kysely.destroy();
    }
  });

  it("runs right after the owner database bootstrap, before any repository reads owner rows", () => {
    const source = readFileSync(join(process.cwd(), "packages/gateway/src/startup/owner-database.ts"), "utf8");
    const bootstrap = source.indexOf("await db.bootstrap();");
    const rekey = source.indexOf("await applyOwnerIdentityRekey(kysely");
    expect(bootstrap).toBeGreaterThan(0);
    expect(rekey).toBeGreaterThan(bootstrap);
    for (const reader of ["createKvStore(", "new CanvasRepository(", "createOwnerChatHistoryRepository(", "startCodexImageBackfill("]) {
      expect(source.indexOf(reader, bootstrap)).toBeGreaterThan(rekey);
    }
  });
});
