import { sql } from "kysely";
import { afterEach, describe, expect, it } from "vitest";
import { WarrenListResponseSchema, WarrenResponseSchema, WarrenCardSchema, WARREN_CAPS } from "../../../packages/contracts/src/rabbits/index.js";
import { RabbitWarrenService } from "../../../packages/gateway/src/rabbits/warrens.js";
import { createRabbitHarness, OTHER, OWNER } from "./support.js";

type Harness = Awaited<ReturnType<typeof createRabbitHarness>>;
let harness: Harness | undefined;
afterEach(async () => { await harness?.close(); harness = undefined; });

const send = (h: Harness, method: string, path: string, body?: unknown, user?: string) =>
  h.request(path, { method, ...(body !== undefined ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}), ...(user ? { user } : {}) });
async function crew(h: Harness) {
  return WarrenResponseSchema.parse(await (await send(h, "POST", "/api/rabbits/warrens", { clientRequestId: "req_warren_1", name: "Release crew" })).json()).warren;
}

describe("warrens (FR-20, R.6)", () => {
  it("creates once per request, adds rabbits and people by revision, and lists them", async () => {
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 1);
    const warren = await crew(harness);
    expect((await crew(harness)).warrenId).toBe(warren.warrenId);
    const withPixel = WarrenResponseSchema.parse(await (await send(harness, "POST", `/api/rabbits/warrens/${warren.warrenId}/members`,
      { baseRevision: warren.revision, member: { kind: "rabbit", ref: pixel.id } })).json()).warren;
    const withHamed = WarrenResponseSchema.parse(await (await send(harness, "POST", `/api/rabbits/warrens/${warren.warrenId}/members`,
      { baseRevision: withPixel.revision, member: { kind: "person", ref: "Hamed" } })).json()).warren;
    expect(withHamed).toMatchObject({ rabbitIds: [pixel.id], people: 1 });
    expect((await send(harness, "POST", `/api/rabbits/warrens/${warren.warrenId}/members`, { baseRevision: warren.revision, member: { kind: "person", ref: "Yuhan" } })).status).toBe(409);
    expect((await send(harness, "POST", `/api/rabbits/warrens/${warren.warrenId}/members`, { baseRevision: withHamed.revision, member: { kind: "rabbit", ref: "bot_ffffffffffffffff" } })).status).toBe(404);
    const list = WarrenListResponseSchema.parse(await (await harness.request("/api/rabbits/warrens")).json()).warrens;
    expect(list.map((entry) => entry.name)).toEqual(["Release crew"]);
    expect(WarrenListResponseSchema.parse(await (await harness.request("/api/rabbits/warrens", { user: OTHER })).json()).warrens).toEqual([]);
    expect((await harness.request(`/api/rabbits/warrens/${warren.warrenId}`, { user: OTHER })).status).toBe(404);
  });

  it("moves cards across columns with no lost update between two movers", async () => {
    harness = await createRabbitHarness();
    const warren = await crew(harness);
    const card = WarrenCardSchema.parse((await (await send(harness, "POST", `/api/rabbits/warrens/${warren.warrenId}/cards`, { title: "Draft notes for 0.1.33" })).json() as { card: unknown }).card);
    expect(card.column).toBe("up_next");
    const [a, b] = await Promise.all([
      send(harness, "PATCH", `/api/rabbits/warrens/${warren.warrenId}/cards/${card.cardId}`, { baseRevision: card.revision, column: "doing" }),
      send(harness, "PATCH", `/api/rabbits/warrens/${warren.warrenId}/cards/${card.cardId}`, { baseRevision: card.revision, column: "waiting_on_people" }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const done = await send(harness, "PATCH", `/api/rabbits/warrens/${warren.warrenId}/cards/${card.cardId}`, { baseRevision: card.revision + 1, column: "done_today" });
    expect(done.status).toBe(200);
    const board = WarrenResponseSchema.parse(await (await harness.request(`/api/rabbits/warrens/${warren.warrenId}`)).json()).warren;
    expect(board.cards.map((entry) => [entry.title, entry.column])).toEqual([["Draft notes for 0.1.33", "done_today"]]);
  });

  it("caps open cards per warren at 200", async () => {
    harness = await createRabbitHarness();
    const warren = await crew(harness);
    const service = new RabbitWarrenService(harness.db as never, async () => undefined);
    for (let index = 0; index < WARREN_CAPS.openCards; index += 1) await service.addCard(OWNER, warren.warrenId, { title: `Card ${index}`, column: "up_next" });
    expect((await send(harness, "POST", `/api/rabbits/warrens/${warren.warrenId}/cards`, { title: "One too many" })).status).toBe(429);
    // Finished cards never push open ones off the board, and reopening one respects the cap.
    const finished = [];
    for (let index = 0; index < WARREN_CAPS.doneTodayShown + 5; index += 1) finished.push(await service.addCard(OWNER, warren.warrenId, { title: `Done ${index}`, column: "done_today" }));
    const board = WarrenResponseSchema.parse(await (await harness.request(`/api/rabbits/warrens/${warren.warrenId}`)).json()).warren;
    expect(board.cards.filter((card) => card.column !== "done_today")).toHaveLength(WARREN_CAPS.openCards);
    expect(board.cards.filter((card) => card.column === "done_today")).toHaveLength(WARREN_CAPS.doneTodayShown);
    const reopen = await send(harness, "PATCH", `/api/rabbits/warrens/${warren.warrenId}/cards/${finished[0]!.cardId}`, { baseRevision: finished[0]!.revision, column: "up_next" });
    expect(reopen.status).toBe(429);
    // Done cards older than 30 days are pruned before the total cap, so they never block new work.
    await sql`UPDATE rabbit_warren_cards SET done_at = now() - interval '31 days' WHERE col = 'done_today'`.execute(harness.db);
    expect((await service.addCard(OWNER, warren.warrenId, { title: "Fresh done", column: "done_today" })).title).toBe("Fresh done");
    expect(Number((await sql<{ count: string | number }>`SELECT count(*) AS count FROM rabbit_warren_cards WHERE col = 'done_today'`.execute(harness.db)).rows[0]!.count)).toBe(1);
  });

  it("refuses a stale card delete, so a card changed since is never erased", async () => {
    harness = await createRabbitHarness();
    const warren = await crew(harness);
    const card = WarrenCardSchema.parse((await (await send(harness, "POST", `/api/rabbits/warrens/${warren.warrenId}/cards`, { title: "Draft notes" })).json() as { card: unknown }).card);
    const path = `/api/rabbits/warrens/${warren.warrenId}/cards/${card.cardId}`;
    const moved = WarrenCardSchema.parse((await (await send(harness, "PATCH", path, { baseRevision: card.revision, title: "Final notes" })).json() as { card: unknown }).card);
    const stale = await send(harness, "DELETE", path, { baseRevision: card.revision });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ code: "conflict", message: expect.any(String) });
    expect((await send(harness, "DELETE", path, {})).status).toBe(400);
    expect((await send(harness, "DELETE", path)).status).toBe(400);
    const board = WarrenResponseSchema.parse(await (await harness.request(`/api/rabbits/warrens/${warren.warrenId}`)).json()).warren;
    expect(board.cards.map((entry) => [entry.title, entry.revision])).toEqual([["Final notes", moved.revision]]);
    expect((await send(harness, "DELETE", path, { baseRevision: moved.revision }, OTHER)).status).toBe(404);
    const removed = await send(harness, "DELETE", path, { baseRevision: moved.revision });
    expect([removed.status, await removed.json()]).toEqual([200, { removed: true }]);
    expect((await send(harness, "DELETE", path, { baseRevision: moved.revision })).status).toBe(404);
    // A deleted warren's cards are gone to the owner.
    const other = WarrenCardSchema.parse((await (await send(harness, "POST", `/api/rabbits/warrens/${warren.warrenId}/cards`, { title: "Left behind" })).json() as { card: unknown }).card);
    expect((await send(harness, "DELETE", `/api/rabbits/warrens/${warren.warrenId}`)).status).toBe(200);
    expect((await send(harness, "DELETE", `/api/rabbits/warrens/${warren.warrenId}/cards/${other.cardId}`, { baseRevision: other.revision })).status).toBe(404);
  });

  it("reads no members of deleted warrens for the sidebar", async () => {
    harness = await createRabbitHarness();
    const live = await crew(harness);
    await send(harness, "POST", `/api/rabbits/warrens/${live.warrenId}/members`, { baseRevision: live.revision, member: { kind: "person", ref: "Hamed" } });
    const gone = WarrenResponseSchema.parse(await (await send(harness, "POST", "/api/rabbits/warrens", { clientRequestId: "req_warren_gone", name: "Old crew" })).json()).warren;
    const first = WarrenResponseSchema.parse(await (await send(harness, "POST", `/api/rabbits/warrens/${gone.warrenId}/members`,
      { baseRevision: gone.revision, member: { kind: "person", ref: "Yuhan" } })).json()).warren;
    await send(harness, "POST", `/api/rabbits/warrens/${gone.warrenId}/members`, { baseRevision: first.revision, member: { kind: "person", ref: "Nima" } });
    expect((await send(harness, "DELETE", `/api/rabbits/warrens/${gone.warrenId}`)).status).toBe(200);
    // Count every row the list reads: one live warren and its one member, nothing from the deleted warren.
    let rowsRead = 0;
    const counted = harness.db.withPlugin({
      transformQuery: (args) => args.node,
      transformResult: async (args) => { rowsRead += args.result.rows.length; return args.result; },
    });
    const list = await new RabbitWarrenService(counted as never, async () => undefined).list(OWNER);
    expect(list).toEqual([{ warrenId: live.warrenId, name: "Release crew", revision: 2, rabbitIds: [], people: 1 }]);
    expect(rowsRead).toBe(2);
  });

  it("purges warrens deleted more than 30 days ago with their members, cards and memory", async () => {
    harness = await createRabbitHarness();
    const make = async (requestId: string) => {
      const warren = WarrenResponseSchema.parse(await (await send(harness!, "POST", "/api/rabbits/warrens", { clientRequestId: requestId, name: requestId })).json()).warren;
      await send(harness!, "POST", `/api/rabbits/warrens/${warren.warrenId}/members`, { baseRevision: warren.revision, member: { kind: "person", ref: "Hamed" } });
      await send(harness!, "POST", `/api/rabbits/warrens/${warren.warrenId}/cards`, { title: "A card" });
      await send(harness!, "POST", `/api/rabbits/warrens/${warren.warrenId}/memory`, { text: "A note" });
      return warren.warrenId;
    };
    const rows = async (warrenId: string) => Promise.all(["rabbit_warrens", "rabbit_warren_members", "rabbit_warren_cards", "rabbit_warren_memory"].map(async (table) =>
      Number((await sql<{ count: string | number }>`SELECT count(*) AS count FROM ${sql.table(table)} WHERE warren_id = ${warrenId}`.execute(harness!.db)).rows[0]!.count)));
    const [old, recent, swept, kept] = [await make("req_old"), await make("req_recent"), await make("req_swept"), await make("req_kept")];
    for (const warrenId of [old, recent, swept]) expect((await send(harness, "DELETE", `/api/rabbits/warrens/${warrenId}`)).status).toBe(200);
    await sql`UPDATE rabbit_warrens SET deleted_at = now() - interval '31 days' WHERE warren_id = ${old}`.execute(harness.db);
    // Creating a warren clears the owner's expired ones; a recently deleted warren and a live one stay.
    await make("req_trigger");
    expect(await rows(old)).toEqual([0, 0, 0, 0]);
    expect(await rows(recent)).toEqual([1, 1, 1, 1]);
    // The sweep covers owners who never create again.
    await sql`UPDATE rabbit_warrens SET deleted_at = now() - interval '31 days' WHERE warren_id = ${swept}`.execute(harness.db);
    expect(await new RabbitWarrenService(harness.db as never, async () => undefined).sweep()).toBe(1);
    expect(await rows(swept)).toEqual([0, 0, 0, 0]);
    expect(await rows(recent)).toEqual([1, 1, 1, 1]);
    expect(await rows(kept)).toEqual([1, 1, 1, 1]);
  });

});
