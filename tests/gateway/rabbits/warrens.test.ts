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
const board = async (h: Harness, warrenId: string) => WarrenResponseSchema.parse(await (await h.request(`/api/rabbits/warrens/${warrenId}`)).json()).warren;
/** Deletes a warren the way a client holding the latest board does: at its current revision. */
const removeWarren = async (h: Harness, warrenId: string) =>
  send(h, "DELETE", `/api/rabbits/warrens/${warrenId}`, { baseRevision: (await board(h, warrenId)).revision });
/** What the database still holds for a warren: [live warren rows, members, cards, memory items]. */
const stored = async (h: Harness, warrenId: string) => {
  const counts = (await sql<{ live: string | number; members: string | number; cards: string | number; memory: string | number }>`SELECT
    (SELECT count(*) FROM rabbit_warrens WHERE warren_id = ${warrenId} AND deleted_at IS NULL) AS live,
    (SELECT count(*) FROM rabbit_warren_members WHERE warren_id = ${warrenId}) AS members,
    (SELECT count(*) FROM rabbit_warren_cards WHERE warren_id = ${warrenId}) AS cards,
    (SELECT count(*) FROM rabbit_warren_memory WHERE warren_id = ${warrenId}) AS memory`.execute(h.db)).rows[0]!;
  return [counts.live, counts.members, counts.cards, counts.memory].map(Number);
};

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
    expect((await removeWarren(harness, warren.warrenId)).status).toBe(200);
    expect((await send(harness, "DELETE", `/api/rabbits/warrens/${warren.warrenId}/cards/${other.cardId}`, { baseRevision: other.revision })).status).toBe(404);
  });

  it("refuses a stale whole-warren delete after another client moved a card or added a note", async () => {
    harness = await createRabbitHarness();
    const warren = await crew(harness);
    const path = `/api/rabbits/warrens/${warren.warrenId}`;
    const card = WarrenCardSchema.parse((await (await send(harness, "POST", `${path}/cards`, { title: "Draft notes" })).json() as { card: unknown }).card);
    // Window A loads the board and keeps it open.
    const seen = await board(harness, warren.warrenId);
    // Window B moves the card. A's delete, based on the older board, is refused and nothing is deleted.
    expect((await send(harness, "PATCH", `${path}/cards/${card.cardId}`, { baseRevision: card.revision, column: "doing" })).status).toBe(200);
    const afterMove = await send(harness, "DELETE", path, { baseRevision: seen.revision });
    expect([afterMove.status, await afterMove.json()]).toEqual([409, { code: "conflict", message: expect.any(String) }]);
    expect(await stored(harness, warren.warrenId)).toEqual([1, 0, 1, 0]);
    // A reloads; B adds a note; A's delete is stale again.
    const reloaded = await board(harness, warren.warrenId);
    expect(reloaded.revision).toBeGreaterThan(seen.revision);
    expect((await send(harness, "POST", `${path}/memory`, { text: "Ship on Friday" })).status).toBe(201);
    expect((await send(harness, "DELETE", path, { baseRevision: reloaded.revision })).status).toBe(409);
    expect(await stored(harness, warren.warrenId)).toEqual([1, 0, 1, 1]);
    const latest = await board(harness, warren.warrenId);
    expect([latest.cards.map((entry) => entry.column), latest.memory.map((entry) => entry.text)]).toEqual([["doing"], ["Ship on Friday"]]);
    // A delete always names the board it was based on, and only the owner's own warren.
    expect((await send(harness, "DELETE", path)).status).toBe(400);
    expect((await send(harness, "DELETE", path, {})).status).toBe(400);
    expect((await send(harness, "DELETE", path, { baseRevision: 0 })).status).toBe(400);
    expect((await send(harness, "DELETE", path, { baseRevision: latest.revision }, OTHER)).status).toBe(404);
    expect(await stored(harness, warren.warrenId)).toEqual([1, 0, 1, 1]);
    // At the current revision the warren goes, once.
    const removed = await send(harness, "DELETE", path, { baseRevision: latest.revision });
    expect([removed.status, await removed.json()]).toEqual([200, { removed: true }]);
    expect((await harness.request(path)).status).toBe(404);
    expect((await send(harness, "DELETE", path, { baseRevision: latest.revision })).status).toBe(404);
    expect((await stored(harness, warren.warrenId))[0]).toBe(0);
  });

  it("advances the warren revision with every change to its cards, notes and members", async () => {
    harness = await createRabbitHarness();
    const warren = await crew(harness);
    const path = `/api/rabbits/warrens/${warren.warrenId}`;
    /** Runs one change, then tries a delete based on the board from before it. */
    const staleAfter = async (label: string, change: (seen: Awaited<ReturnType<typeof board>>) => Promise<Response>) => {
      const seen = await board(harness!, warren.warrenId);
      const changed = await change(seen);
      expect([label, changed.ok]).toEqual([label, true]);
      const stale = await send(harness!, "DELETE", path, { baseRevision: seen.revision });
      expect([label, stale.status]).toEqual([label, 409]);
      expect([label, (await board(harness!, warren.warrenId)).revision]).toEqual([label, seen.revision + 1]);
    };
    await staleAfter("card add", () => send(harness!, "POST", `${path}/cards`, { title: "Draft notes" }));
    await staleAfter("card move", (seen) => send(harness!, "PATCH", `${path}/cards/${seen.cards[0]!.cardId}`, { baseRevision: seen.cards[0]!.revision, column: "done_today" }));
    await staleAfter("card reopen", (seen) => send(harness!, "PATCH", `${path}/cards/${seen.cards[0]!.cardId}`, { baseRevision: seen.cards[0]!.revision, column: "doing" }));
    await staleAfter("card rename", (seen) => send(harness!, "PATCH", `${path}/cards/${seen.cards[0]!.cardId}`, { baseRevision: seen.cards[0]!.revision, title: "Final notes" }));
    await staleAfter("card delete", (seen) => send(harness!, "DELETE", `${path}/cards/${seen.cards[0]!.cardId}`, { baseRevision: seen.cards[0]!.revision }));
    await staleAfter("note add", () => send(harness!, "POST", `${path}/memory`, { text: "Ship on Friday" }));
    await staleAfter("note remove", (seen) => send(harness!, "DELETE", `${path}/memory/${seen.memory[0]!.itemId}`, {}));
    await staleAfter("member add", (seen) => send(harness!, "POST", `${path}/members`, { baseRevision: seen.revision, member: { kind: "person", ref: "Hamed" } }));
    await staleAfter("member remove", (seen) => send(harness!, "DELETE", `${path}/members`, { baseRevision: seen.revision, member: { kind: "person", ref: "Hamed" } }));
    // A change that did not happen leaves the revision alone: a stale card move, a missing card, a missing note.
    const card = WarrenCardSchema.parse((await (await send(harness, "POST", `${path}/cards`, { title: "Left alone" })).json() as { card: unknown }).card);
    const seen = await board(harness, warren.warrenId);
    expect((await send(harness, "PATCH", `${path}/cards/${card.cardId}`, { baseRevision: card.revision + 3, column: "doing" })).status).toBe(409);
    expect((await send(harness, "DELETE", `${path}/cards/${card.cardId}`, { baseRevision: card.revision + 3 })).status).toBe(409);
    expect((await send(harness, "DELETE", `${path}/cards/wcd_${"0".repeat(20)}`, { baseRevision: 1 })).status).toBe(404);
    expect((await send(harness, "DELETE", `${path}/memory/wmm_${"0".repeat(20)}`, {})).status).toBe(404);
    expect((await board(harness, warren.warrenId)).revision).toBe(seen.revision);
    expect((await send(harness, "DELETE", path, { baseRevision: seen.revision })).status).toBe(200);
    // Nothing in a deleted warren changes afterwards.
    expect((await send(harness, "PATCH", `${path}/cards/${card.cardId}`, { baseRevision: card.revision, column: "doing" })).status).toBe(404);
    expect((await send(harness, "POST", `${path}/memory`, { text: "Too late" })).status).toBe(404);
  });

  it("lets a delete racing a card move end one way: the move is kept, or the warren goes after it", async () => {
    harness = await createRabbitHarness();
    const warren = await crew(harness);
    const path = `/api/rabbits/warrens/${warren.warrenId}`;
    const card = WarrenCardSchema.parse((await (await send(harness, "POST", `${path}/cards`, { title: "Draft notes" })).json() as { card: unknown }).card);
    const seen = await board(harness, warren.warrenId);
    const [moved, removed] = await Promise.all([
      send(harness, "PATCH", `${path}/cards/${card.cardId}`, { baseRevision: card.revision, column: "doing" }),
      send(harness, "DELETE", path, { baseRevision: seen.revision }),
    ]);
    // Never both: a delete that wins makes the move not found; a move that wins makes the delete stale.
    expect([[200, 409], [404, 200]]).toContainEqual([moved.status, removed.status]);
    expect((await stored(harness, warren.warrenId))[0]).toBe(moved.status === 200 ? 1 : 0);
  });

  it("reads no members of deleted warrens for the sidebar", async () => {
    harness = await createRabbitHarness();
    const live = await crew(harness);
    await send(harness, "POST", `/api/rabbits/warrens/${live.warrenId}/members`, { baseRevision: live.revision, member: { kind: "person", ref: "Hamed" } });
    const gone = WarrenResponseSchema.parse(await (await send(harness, "POST", "/api/rabbits/warrens", { clientRequestId: "req_warren_gone", name: "Old crew" })).json()).warren;
    const first = WarrenResponseSchema.parse(await (await send(harness, "POST", `/api/rabbits/warrens/${gone.warrenId}/members`,
      { baseRevision: gone.revision, member: { kind: "person", ref: "Yuhan" } })).json()).warren;
    await send(harness, "POST", `/api/rabbits/warrens/${gone.warrenId}/members`, { baseRevision: first.revision, member: { kind: "person", ref: "Nima" } });
    expect((await removeWarren(harness, gone.warrenId)).status).toBe(200);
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
    for (const warrenId of [old, recent, swept]) expect((await removeWarren(harness, warrenId)).status).toBe(200);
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
