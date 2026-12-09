import { afterEach, describe, expect, it } from "vitest";
import { MATRIX_RABBIT_ID, RabbitProfileResponseSchema } from "../../../packages/contracts/src/rabbits/index.js";
import { createRabbitHarness } from "./support.js";

type Harness = Awaited<ReturnType<typeof createRabbitHarness>>;
let harness: Harness | undefined;
afterEach(async () => { await harness?.close(); harness = undefined; });

const send = (h: Harness, method: string, path: string, body: unknown) =>
  h.request(path, { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });

describe("The rabbit's built-in controls (Codex P1)", () => {
  it("refuses pause, autonomy and character edits it could not honour, and keeps look and pronouns editable", async () => {
    harness = await createRabbitHarness();
    const h = harness;
    const read = async () => RabbitProfileResponseSchema.parse(await (await h.request(`/api/rabbits/${MATRIX_RABBIT_ID}/profile`)).json()).profile;
    const profile = await read();
    expect((await send(h, "POST", `/api/rabbits/${MATRIX_RABBIT_ID}/pause`, { baseRevision: profile.revision })).status).toBe(403);
    expect((await send(h, "POST", `/api/rabbits/${MATRIX_RABBIT_ID}/autonomy`, { baseRevision: profile.revision, autonomy: "full" })).status).toBe(403);
    expect((await send(h, "PATCH", `/api/rabbits/${MATRIX_RABBIT_ID}`, { baseRevision: profile.revision, traitChips: ["Bold"] })).status).toBe(403);
    expect((await read()).revision).toBe(profile.revision);
    const pronouns = await send(h, "PATCH", `/api/rabbits/${MATRIX_RABBIT_ID}`, { baseRevision: profile.revision, pronouns: "they/them" });
    expect(pronouns.status).toBe(200);
  });
});
