import { afterEach, describe, expect, it } from "vitest";
import { RabbitRelationshipListResponseSchema } from "../../../packages/contracts/src/rabbits/index.js";
import { RabbitRelationshipService } from "../../../packages/gateway/src/rabbits/relationships.js";
import { createRabbitHarness, OTHER, OWNER } from "./support.js";

type Harness = Awaited<ReturnType<typeof createRabbitHarness>>;
let harness: Harness | undefined;
afterEach(async () => { await harness?.close(); harness = undefined; });

const add = (h: Harness, from: string, to: string, kind = "hands_off_to", user?: string) => h.request("/api/rabbits/relationships", {
  method: "POST", headers: { "content-type": "application/json" }, ...(user ? { user } : {}),
  body: JSON.stringify({ from: { kind: "rabbit", ref: from }, to: { kind: "rabbit", ref: to }, kind }),
});

describe("relationships (FR-22, R.8)", () => {
  it("adds edges, rejects a hand-off cycle, and routes hand-offs", async () => {
    harness = await createRabbitHarness();
    const [a, b, c] = [await harness.createAgent(OWNER, "Pixel", 1), await harness.createAgent(OWNER, "Scout", 2), await harness.createAgent(OWNER, "Medic", 3)];
    expect((await add(harness, a.id, b.id)).status).toBe(201);
    expect((await add(harness, b.id, c.id)).status).toBe(201);
    expect((await add(harness, c.id, a.id)).status).toBe(409);
    expect((await add(harness, c.id, a.id, "works_with")).status).toBe(201);
    expect((await add(harness, a.id, a.id)).status).toBe(400);
    expect((await add(harness, a.id, "bot_ffffffffffffffff")).status).toBe(404);
    const list = RabbitRelationshipListResponseSchema.parse(await (await harness.request("/api/rabbits/relationships")).json()).relationships;
    expect(list.map((edge) => edge.kind)).toEqual(["hands_off_to", "hands_off_to", "works_with"]);
    expect(await new RabbitRelationshipService(harness.db as never, async () => undefined).handOffTargets(OWNER, a.id)).toEqual([b.id]);
    expect(RabbitRelationshipListResponseSchema.parse(await (await harness.request("/api/rabbits/relationships", { user: OTHER })).json()).relationships).toEqual([]);
  });

  it("never lets two concurrent adds close a loop together", async () => {
    harness = await createRabbitHarness();
    const [a, b] = [await harness.createAgent(OWNER, "Pixel", 1), await harness.createAgent(OWNER, "Scout", 2)];
    const results = await Promise.all([add(harness, a.id, b.id, "reports_to"), add(harness, b.id, a.id, "reports_to")]);
    expect(results.map((response) => response.status).sort()).toEqual([201, 409]);
  });
});
