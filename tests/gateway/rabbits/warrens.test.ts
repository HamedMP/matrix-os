import { afterEach, describe, expect, it } from "vitest";
import { WarrenListResponseSchema, WarrenResponseSchema, WarrenCardSchema, WARREN_CAPS, warrenContext } from "../../../packages/contracts/src/rabbits/index.js";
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
  });

  it("adds shared memory to member rabbits' run context, capped at 4 KB, and only theirs", async () => {
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 1);
    const scout = await harness.createAgent(OWNER, "Scout", 2);
    const warren = await crew(harness);
    await send(harness, "POST", `/api/rabbits/warrens/${warren.warrenId}/members`, { baseRevision: warren.revision, member: { kind: "rabbit", ref: pixel.id } });
    await send(harness, "POST", `/api/rabbits/warrens/${warren.warrenId}/memory`, { text: "Release day is Tuesday" });
    const service = new RabbitWarrenService(harness.db as never, async () => undefined);
    expect(await service.contextFor(OWNER, pixel.id)).toContain("Release crew: Release day is Tuesday");
    expect(await service.contextFor(OWNER, scout.id)).toBe("");
    const long = warrenContext(Array.from({ length: 50 }, (_, index) => ({ warren: "W", text: `${index} ${"x".repeat(400)}` })));
    expect(new TextEncoder().encode(long).length).toBeLessThanOrEqual(WARREN_CAPS.contextBytes);
  });
});
