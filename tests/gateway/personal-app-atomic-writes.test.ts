import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import peopleManifest from "../../home/apps/brain-people/matrix.json";
import choresManifest from "../../home/apps/chores/matrix.json";
import birthdaysManifest from "../../home/apps/birthdays/matrix.json";
import { createAppDb, type AppDb } from "../../packages/gateway/src/app-db";
import { createAppRegistry } from "../../packages/gateway/src/app-db-registry";
import { createQueryEngine, type QueryEngine } from "../../packages/gateway/src/app-db-query";
import { markAuthContextReady, setPlatformVerifiedPrincipal, DELEGATED_RUN_PRINCIPAL_CONTEXT_KEY } from "../../packages/gateway/src/request-principal";
import { registerBridgeDataRoutes } from "../../packages/gateway/src/server/bridge-routes";

const personColumns = {
  name: "Alex", relation: null, last_contact_on: null, last_contact_channel: null,
  rhythm_days: null, birthday: null, since: null, notes: "First note  ",
};

describe("owner-personal app atomic writes through the mounted bridge", () => {
  let db: AppDb;
  let engine: QueryEngine;
  let app: Hono;
  let notify: ReturnType<typeof vi.fn>;
  let legacyNotify: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    const instance = await KyselyPGlite.create();
    const bundle = createAppDb({ dialect: instance.dialect });
    db = bundle.db;
    await db.bootstrap();
    const appRegistry = createAppRegistry(db, bundle.kysely);
    for (const manifest of [peopleManifest, choresManifest, birthdaysManifest]) {
      await appRegistry.register({ slug: manifest.slug, name: manifest.name, tables: manifest.storage.tables });
    }
    engine = createQueryEngine(db);
    notify = vi.fn();
    legacyNotify = vi.fn();
    app = new Hono();
    app.use("*", async (c, next) => {
      markAuthContextReady(c);
      const actor = c.req.header("test-actor");
      if (actor) setPlatformVerifiedPrincipal(c, actor);
      if (c.req.header("test-delegated")) c.set(DELEGATED_RUN_PRINCIPAL_CONTEXT_KEY as never, true);
      return next();
    });
    registerBridgeDataRoutes(app, {
      homePath: "/unused", queryEngine: engine, appRegistry, kvStore: null,
      ensureAppProvisioned: async () => {}, broadcast: legacyNotify,
      personalWrites: { env: { NODE_ENV: "production", MATRIX_USER_ID: "owner" }, broadcastToOwner: notify },
      queryBodyLimit: bodyLimit({ maxSize: 64 * 1024 }), dataBodyLimit: bodyLimit({ maxSize: 1024 }),
      logUnexpectedJsonParseFailure: vi.fn(),
    });
  });
  afterEach(async () => { await db?.destroy(); });

  function query(body: unknown, headers: Record<string, string> = {}) {
    return app.request("/api/bridge/query", {
      method: "POST", headers: { "content-type": "application/json", "test-actor": "owner", ...headers },
      body: JSON.stringify(body),
    });
  }

  async function people(notes = "  Duplicate note") {
    const keep = { ...personColumns, ...(await engine.insert("brain-people", "people", personColumns)) };
    const other = { ...personColumns, name: "Duplicate", relation: "Friend", last_contact_on: "2026-12-01", last_contact_channel: "Email", notes };
    const duplicate = { ...other, ...(await engine.insert("brain-people", "people", other)) };
    return { action: "mergePeople", app: "brain-people", keep, duplicate };
  }

  async function swap() {
    const chore = { assignee: null, ...(await engine.insert("chores", "chores", { name: "Wash dishes", assignee: null })) };
    const withChore = { assignee: "Host", ...(await engine.insert("chores", "chores", { name: "Sweep", assignee: "Host" })) };
    const { id: swapId } = await engine.insert("chores", "swaps", { chore_id: chore.id, with_chore_id: withChore.id, status: "requested" });
    return { action: "acceptChoreSwap", app: "chores", swapId, chore, withChore };
  }

  it("reports capability only for an authorized owning app and rejects cross-app and delegated mutations", async () => {
    const capability = { app: "brain-people", action: "personalWritesAvailable" };
    expect(await (await query(capability)).json()).toEqual({ available: true });
    expect((await query(capability, { "test-actor": "another-user" })).status).toBe(403);
    expect((await query(capability, { "test-delegated": "1" })).status).toBe(403);
    expect((await query(capability, { origin: "null" })).status).toBe(403);
    const body = await people();
    expect((await query({ ...body, app: "chores" })).status).toBe(400);
    expect((await query({ ...body, table: "other" })).status).toBe(400);
    expect((await engine.find("brain-people", "people"))).toHaveLength(2);
    expect(notify).not.toHaveBeenCalled();
  });

  it("preserves both notes and field precedence and notifies only after committing", async () => {
    const body = await people();
    const onCommit = vi.fn(() => engine.findOne("brain-people", "people", body.duplicate.id));
    notify.mockImplementation(onCommit);
    const reply = await query(body);
    expect(reply.status).toBe(200);
    const person = {
      ...body.keep, relation: "Friend", last_contact_on: "2026-12-01", last_contact_channel: "Email",
      notes: "First note  \n  Duplicate note",
    };
    expect(await reply.json()).toEqual({ ok: true, person, removedId: body.duplicate.id });
    expect(await onCommit.mock.results[0]?.value).toBeNull();
    expect(await engine.findOne("brain-people", "people", person.id)).toMatchObject(person);
    expect(notify).toHaveBeenCalledExactlyOnceWith("owner", { type: "data:change", app: "brain-people", key: "people" });
  });

  it("leaves People intact on stale and missing rows or a merged value over 4000 UTF-16 units", async () => {
    const body = await people("💚".repeat(2_000));
    expect(await (await query(body)).json()).toEqual({ ok: false, reason: "notes_too_long" });
    await engine.update("brain-people", "people", body.duplicate.id, { notes: "Edited after snapshot" });
    expect(await (await query(body)).json()).toEqual({ ok: false, reason: "stale" });
    const missing = { ...body, duplicate: { ...body.duplicate, id: randomUUID() } };
    expect(await (await query(missing)).json()).toEqual({ ok: false, reason: "stale" });
    expect(await engine.findOne("brain-people", "people", body.keep.id)).toMatchObject(body.keep);
    expect(await engine.findOne("brain-people", "people", body.duplicate.id)).toMatchObject({ notes: "Edited after snapshot" });
    expect(notify).not.toHaveBeenCalled();
  });

  it("rolls back the People survivor update when duplicate deletion fails", async () => {
    const body = await people();
    await db.raw('CREATE TABLE "brain-people".reference (person_id uuid REFERENCES "brain-people".people(id))');
    await db.raw('INSERT INTO "brain-people".reference VALUES ($1)', [body.duplicate.id]);
    expect((await query(body)).status).toBe(500);
    expect(await engine.findOne("brain-people", "people", body.keep.id)).toMatchObject(body.keep);
    expect(await engine.findOne("brain-people", "people", body.duplicate.id)).toMatchObject(body.duplicate);
    expect(notify).not.toHaveBeenCalled();
  });

  it("conflicts on a changed assignee and replays a committed Chores acceptance without another write", async () => {
    const body = await swap();
    await engine.update("chores", "chores", body.chore.id, { assignee: "Edited" });
    expect(await (await query(body)).json()).toEqual({ ok: false, reason: "stale" });
    expect(notify).not.toHaveBeenCalled();
    const accepted = { ...body, chore: { ...body.chore, assignee: "Edited" } };
    const assignments = [{ ...body.chore, assignee: "Host" }, { ...body.withChore, assignee: "Edited" }];
    expect(await (await query(accepted)).json()).toEqual({ ok: true, outcome: "accepted", swapId: body.swapId, assignments });
    const lateDecline = await query({ action: "update", app: "chores", table: "swaps", id: body.swapId, data: { status: "declined" } });
    expect(lateDecline.status).toBe(409);
    expect(await (await query(accepted)).json()).toEqual({ ok: true, outcome: "already_accepted", swapId: body.swapId });
    for (const row of assignments) expect(await engine.findOne("chores", "chores", row.id)).toMatchObject(row);
    expect(await engine.findOne("chores", "swaps", body.swapId)).toMatchObject({ status: "accepted" });
    expect(notify.mock.calls).toEqual([
      ["owner", { type: "data:change", app: "chores", key: "chores" }],
      ["owner", { type: "data:change", app: "chores", key: "swaps" }],
    ]);
  });

  it("keeps a decline terminal when it wins before acceptance", async () => {
    const body = await swap();
    const declined = await query({ action: "update", app: "chores", table: "swaps", id: body.swapId, data: { status: "declined" } });
    expect(declined.status).toBe(200);
    expect(await (await query(body)).json()).toEqual({ ok: false, reason: "stale" });
    expect(await engine.findOne("chores", "swaps", body.swapId)).toMatchObject({ status: "declined" });
    for (const row of [body.chore, body.withChore]) expect(await engine.findOne("chores", "chores", row.id)).toMatchObject(row);
    expect(notify).toHaveBeenCalledExactlyOnceWith("owner", { type: "data:change", app: "chores", key: "swaps" });
  });

  it("rolls back both assignment changes when recording acceptance fails", async () => {
    const body = await swap();
    await db.raw('ALTER TABLE "chores".swaps ADD CHECK (status <> \'accepted\')');
    expect((await query(body)).status).toBe(500);
    for (const row of [body.chore, body.withChore]) expect(await engine.findOne("chores", "chores", row.id)).toMatchObject(row);
    expect(await engine.findOne("chores", "swaps", body.swapId)).toMatchObject({ status: "requested" });
    expect(notify).not.toHaveBeenCalled();
  });

  it("returns one authoritative gift list when two edits contend on the same legacy null", async () => {
    const { id: dateId } = await engine.insert("birthdays", "dates", { name: "Alex", gift_ideas: null });
    const action = { app: "birthdays", action: "updateBirthdayGiftIdeas", dateId, expected: null };
    expect(await (await query({ app: "birthdays", action: "personalWritesAvailable" })).json()).toEqual({ available: true });
    const replies = await Promise.all([query({ ...action, next: ["Book"] }), query({ ...action, next: ["Puzzle"] })]);
    const results = await Promise.all(replies.map((reply) => reply.json()));
    const winner = results.find((result) => result.ok);
    expect(winner?.giftIdeas).toHaveLength(1);
    expect(results).toContainEqual({ ok: false, reason: "stale" });
    expect(await engine.findOne("birthdays", "dates", dateId)).toMatchObject({ gift_ideas: winner.giftIdeas });
    expect(notify).toHaveBeenCalledExactlyOnceWith("owner", { type: "data:change", app: "birthdays", key: "dates" });
    expect(legacyNotify).not.toHaveBeenCalled();
    await engine.delete("birthdays", "dates", dateId);
    expect(await (await query({ ...action, expected: winner.giftIdeas, next: ["Plant"] })).json()).toEqual({ ok: false, reason: "missing" });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("rejects legacy replacements and cross-app gift writes while preserving ordinary date edits", async () => {
    const inserted = await query({ app: "birthdays", action: "insert", table: "dates", data: { name: "Alex" } });
    expect(inserted.status).toBe(201);
    const { id: dateId } = await inserted.json();
    expect(await engine.findOne("birthdays", "dates", dateId)).toMatchObject({ gift_ideas: [] });
    const legacy = { app: "birthdays", table: "dates", id: dateId, action: "update" };
    expect((await query({ ...legacy, data: { name: "Updated", gift_ideas: ["Unsafe legacy edit"] } })).status).toBe(409);
    expect((await query({ ...legacy, data: { name: "Updated" } })).status).toBe(200);
    const action = { app: "birthdays", action: "updateBirthdayGiftIdeas", dateId, expected: [], next: ["Plant"] };
    expect((await query({ ...action, app: "chores" })).status).toBe(400);
    expect((await query(action, { "test-actor": "another-user" })).status).toBe(403);
    expect((await query({ ...action, next: ["🎁".repeat(101)] })).status).toBe(400);
    expect(await engine.findOne("birthdays", "dates", dateId)).toMatchObject({ name: "Updated", gift_ideas: [] });
  });
});
