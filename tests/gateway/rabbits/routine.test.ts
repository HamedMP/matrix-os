import { sql } from "kysely";
import { afterEach, describe, expect, it } from "vitest";
import { RabbitRoutineDayResponseSchema } from "../../../packages/contracts/src/rabbits/index.js";
import { insertChat } from "../bots/bot-state-support.js";
import { createRabbitHarness, OTHER, OWNER } from "./support.js";

type Harness = Awaited<ReturnType<typeof createRabbitHarness>>;
let harness: Harness | undefined;
afterEach(async () => { await harness?.close(); harness = undefined; });

async function routine(h: Harness, botId: string, routineId: string, schedule: unknown, status = "active") {
  const proposal = { name: `Routine ${routineId}`, prompt: "Do the thing", schedule, selection: { instanceId: "matrix_chatgpt_plan", model: "gpt" }, authorizedEffects: ["read"] };
  await sql`INSERT INTO bot_routines (routine_id, owner_id, bot_id, chat_id, proposal, approved_source, approval_id, status, next_fire_at, revision, created_at, updated_at)
    VALUES (${routineId}, ${OWNER}, ${botId}, 'chat_routine0001', ${JSON.stringify(proposal)}::jsonb, NULL, NULL, ${status}, ${"2026-12-08T07:00:00.000Z"}, 1, now(), now())`.execute(h.db);
}

describe("daily routine (FR-21, R.7)", () => {
  it("lays out the day's fires in the viewer's time zone, newest routines included, other owners excluded", async () => {
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 1);
    await insertChat(harness.db, "chat_routine0001", OWNER);
    await sql`INSERT INTO bot_chat_bindings (owner_id, bot_id, chat_id, kind, created_at) VALUES (${OWNER}, ${pixel.id}, 'chat_routine0001', 'direct', now())`.execute(harness.db);
    await routine(harness, pixel.id, "rt_aaaaaaaaaaaaaaaaaaaaaaa1", { kind: "cron", expr: "30 8 * * 1-5", tz: "Europe/Stockholm" });
    await routine(harness, pixel.id, "rt_aaaaaaaaaaaaaaaaaaaaaaa2", { kind: "interval", everyMs: 6 * 3_600_000 }, "paused");
    await routine(harness, pixel.id, "rt_aaaaaaaaaaaaaaaaaaaaaaa3", { kind: "once", at: "2026-12-09T10:00:00.000Z" });
    const day = RabbitRoutineDayResponseSchema.parse(await (await harness.request("/api/rabbits/routine?date=2026-12-08&tz=Europe/Stockholm")).json());
    const standup = day.blocks.filter((block) => block.routineId === "rt_aaaaaaaaaaaaaaaaaaaaaaa1");
    expect(standup.map((block) => block.at)).toEqual(["2026-12-08T07:30:00.000Z"]);
    expect(day.blocks.filter((block) => block.routineId === "rt_aaaaaaaaaaaaaaaaaaaaaaa2")).toHaveLength(4);
    expect(day.blocks.find((block) => block.routineId === "rt_aaaaaaaaaaaaaaaaaaaaaaa2")?.active).toBe(false);
    expect(day.blocks.some((block) => block.routineId === "rt_aaaaaaaaaaaaaaaaaaaaaaa3")).toBe(false);
    const other = RabbitRoutineDayResponseSchema.parse(await (await harness.request("/api/rabbits/routine?date=2026-12-08&tz=UTC", { user: OTHER })).json());
    expect(other.blocks).toEqual([]);
    expect((await harness.request("/api/rabbits/routine?date=2026-12-08&tz=Not/AZone")).status).toBe(400);
  });

  it("summarizes a once-a-minute routine instead of dropping fires, and hides archived routines", async () => {
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 1);
    await insertChat(harness.db, "chat_routine0001", OWNER);
    await sql`INSERT INTO bot_chat_bindings (owner_id, bot_id, chat_id, kind, created_at) VALUES (${OWNER}, ${pixel.id}, 'chat_routine0001', 'direct', now())`.execute(harness.db);
    await routine(harness, pixel.id, "rt_bbbbbbbbbbbbbbbbbbbbbbb1", { kind: "interval", everyMs: 60_000 });
    await routine(harness, pixel.id, "rt_bbbbbbbbbbbbbbbbbbbbbbb2", { kind: "cron", expr: "0 9 * * *", tz: "UTC" }, "archived");
    const day = RabbitRoutineDayResponseSchema.parse(await (await harness.request("/api/rabbits/routine?date=2026-12-08&tz=UTC")).json());
    expect(day.frequent).toEqual([expect.objectContaining({ routineId: "rt_bbbbbbbbbbbbbbbbbbbbbbb1", fires: 1440 })]);
    expect(day.blocks).toEqual([]);
  });
});
