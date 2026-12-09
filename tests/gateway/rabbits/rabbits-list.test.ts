import { afterEach, describe, expect, it } from "vitest";
import { MATRIX_RABBIT_ID, RabbitListResponseSchema, RabbitGetResponseSchema } from "../../../packages/contracts/src/rabbits/index.js";
import { createRabbitHarness, OTHER, OWNER } from "./support.js";

type Harness = Awaited<ReturnType<typeof createRabbitHarness>>;
let harness: Harness | undefined;
afterEach(async () => { await harness?.close(); harness = undefined; });

async function list(h: Harness, query = "", init: Parameters<Harness["request"]>[1] = {}) {
  const response = await h.request(`/api/rabbits${query}`, init);
  return { response, body: await response.json() as Record<string, unknown> };
}

describe("GET /api/rabbits (A1 gallery)", () => {
  it("shows existing bots as rabbits with The rabbit pinned first", async () => {
    harness = await createRabbitHarness();
    await harness.createAgent(OWNER, "Pixel", 1);
    await harness.createAgent(OWNER, "Scout", 2);
    const { response, body } = await list(harness);
    expect(response.status).toBe(200);
    const page = RabbitListResponseSchema.parse(body);
    expect(page.rabbits.map((rabbit) => [rabbit.name, rabbit.handle])).toEqual([["The rabbit", "the-rabbit"], ["Pixel", "pixel"], ["Scout", "scout"]]);
    expect(page.rabbits[0]).toMatchObject({ rabbitId: MATRIX_RABBIT_ID, isMatrixRabbit: true, look: { colour: "cream", accessory: "bow_tie" } });
    expect(page.rabbits.every((rabbit) => rabbit.today.kind === "unknown" && rabbit.status.state === "idle")).toBe(true);
    expect(page.nextCursor).toBeNull();
  });

  it("never shows owner B's rabbits to owner A", async () => {
    harness = await createRabbitHarness();
    await harness.createAgent(OTHER, "Secret", 1);
    const page = RabbitListResponseSchema.parse((await list(harness)).body);
    expect(page.rabbits.map((rabbit) => rabbit.name)).toEqual(["The rabbit"]);
    const other = await harness.request(`/api/rabbits`, { user: OTHER });
    expect(RabbitListResponseSchema.parse(await other.json()).rabbits.map((rabbit) => rabbit.name)).toEqual(["The rabbit", "Secret"]);
  });

  it("answers 401 without a principal and 503 unavailable (never 404) with the flag off", async () => {
    harness = await createRabbitHarness();
    expect((await list(harness, "", { user: null })).response.status).toBe(401);
    await harness.close();
    harness = await createRabbitHarness({ env: { MATRIX_FLAGS: "studio_v2" } });
    const off = await list(harness);
    expect(off.response.status).toBe(503);
    expect(off.body).toEqual({ code: "unavailable", message: expect.any(String) });
    for (const env of [{ MATRIX_FLAGS: "all", MATRIX_FEATURE_RABBITS: "off" }, { MATRIX_FLAGS: "all,-studio_v2" }, { MATRIX_FLAGS: "studio_v2_rabbits" }]) {
      await harness.close();
      harness = await createRabbitHarness({ env });
      expect((await list(harness)).response.status, JSON.stringify(env)).toBe(503);
    }
    await harness.close();
    harness = await createRabbitHarness({ env: { MATRIX_FLAGS: "all,-studio_v2_rabbits_world" } });
    expect((await list(harness)).response.status).toBe(200);
  });

  it("pages with a bounded cursor and keeps every rabbit exactly once", async () => {
    harness = await createRabbitHarness();
    for (let index = 0; index < 7; index += 1) await harness.createAgent(OWNER, `Rabbit ${index}`, index);
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let pageNumber = 0; pageNumber < 10; pageNumber += 1) {
      const page = RabbitListResponseSchema.parse((await list(harness, `?limit=3${cursor ? `&cursor=${cursor}` : ""}`)).body);
      expect(page.rabbits.length).toBeLessThanOrEqual(3);
      seen.push(...page.rabbits.map((rabbit) => rabbit.rabbitId));
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toHaveLength(8);
    expect(new Set(seen).size).toBe(8);
    expect(seen[0]).toBe(MATRIX_RABBIT_ID);
    expect((await list(harness, "?limit=101")).response.status).toBe(400);
  });

  it("rejects an invalid cursor without leaking validation details", async () => {
    harness = await createRabbitHarness();
    for (const cursor of ["!!!", Buffer.from("{}").toString("base64url"), "a".repeat(513)]) {
      const { response, body } = await list(harness, `?cursor=${cursor}`);
      expect(response.status).toBe(400);
      expect(Object.keys(body).sort()).toEqual(["code", "message"]);
      expect(body.code).toBe("invalid_request");
    }
  });

  it("returns only The rabbit for rabbits.list({ default: true })", async () => {
    harness = await createRabbitHarness();
    await harness.createAgent(OWNER, "Pixel", 1);
    const page = RabbitListResponseSchema.parse((await list(harness, "?default=true")).body);
    expect(page.rabbits.map((rabbit) => rabbit.rabbitId)).toEqual([MATRIX_RABBIT_ID]);
  });

  it("serves the same page through POST /api/v1/rabbits.list, and checks token scopes", async () => {
    harness = await createRabbitHarness();
    await harness.createAgent(OWNER, "Pixel", 1);
    const rest = RabbitListResponseSchema.parse((await list(harness, "?limit=5")).body);
    const viaOperation = await harness.request("/api/v1/rabbits.list", {
      method: "POST", body: JSON.stringify({ limit: 5 }), headers: { "content-type": "application/json" }, scopes: "rabbits.read",
    });
    expect(viaOperation.status).toBe(200);
    const withoutClock = (rabbits: typeof rest.rabbits) => rabbits.map(({ status: { asOf: _asOf, ...status }, needs, ...rabbit }) => ({
      ...rabbit, status, needs: Object.fromEntries(Object.entries(needs ?? {}).map(([kind, { asOf: _at, ...meter }]) => [kind, meter])),
    }));
    expect(withoutClock(RabbitListResponseSchema.parse(await viaOperation.json()).rabbits)).toEqual(withoutClock(rest.rabbits));
    const noScope = await harness.request("/api/v1/rabbits.list", {
      method: "POST", body: "{}", headers: { "content-type": "application/json" }, scopes: "agents.read",
    });
    expect(noScope.status).toBe(403);
    const oversized = await harness.request("/api/v1/rabbits.list", {
      method: "POST", body: JSON.stringify({ pad: "x".repeat(70 * 1024) }), headers: { "content-type": "application/json" },
    });
    expect(oversized.status).toBe(400);
  });

  it("gets one rabbit, and 404s an archived or unknown one", async () => {
    harness = await createRabbitHarness();
    const agent = await harness.createAgent(OWNER, "Pixel", 1);
    const got = RabbitGetResponseSchema.parse(await (await harness.request(`/api/rabbits/${agent.id}`)).json());
    expect(got.rabbit).toMatchObject({ rabbitId: agent.id, name: "Pixel", handle: "pixel" });
    await harness.agents.update({ type: "personal", ownerId: OWNER }, agent.id, { baseRevision: agent.revision, archived: true });
    expect((await harness.request(`/api/rabbits/${agent.id}`)).status).toBe(404);
    expect((await harness.request(`/api/rabbits/bot_doesnotexist0`)).status).toBe(404);
    expect((await harness.request(`/api/rabbits/not-a-bot`)).status).toBe(400);
    expect((await harness.request(`/api/rabbits/${agent.id}`, { user: OTHER })).status).toBe(404);
  });
});

describe("operation body validation", () => {
  it("maps malformed JSON to invalid_request", async () => {
    harness = await createRabbitHarness();
    const response = await harness.request("/api/v1/rabbits.list", { method: "POST", body: "{not json", headers: { "content-type": "application/json" } });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ code: "invalid_request", message: expect.any(String) });
  });
});
