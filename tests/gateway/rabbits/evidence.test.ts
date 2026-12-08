import { sql } from "kysely";
import { afterEach, describe, expect, it } from "vitest";
import { RabbitActivityResponseSchema, RabbitSkillsResponseSchema } from "../../../packages/contracts/src/rabbits/index.js";
import { RabbitEvidenceIngestor } from "../../../packages/gateway/src/rabbits/evidence-ingestor.js";
import { insertChat } from "../bots/bot-state-support.js";
import { createRabbitHarness, OTHER, OWNER } from "./support.js";

type Harness = Awaited<ReturnType<typeof createRabbitHarness>>;
let harness: Harness | undefined;
afterEach(async () => { await harness?.close(); harness = undefined; });

const skills = async (h: Harness, id: string) => RabbitSkillsResponseSchema.parse(await (await h.request(`/api/rabbits/${id}/skills`)).json()).skills;

describe("measured skills (A6)", () => {
  it("shows Level 1 with no fill before any evidence, then levels up only from recorded results", async () => {
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 1);
    await harness.request("/api/rabbits");
    await sql`UPDATE rabbit_profiles SET skill_areas = ARRAY['Frontend'] WHERE rabbit_id = ${pixel.id}`.execute(harness.db);
    expect(await skills(harness, pixel.id)).toEqual([{ area: "Frontend", level: 1, progress: 0, points: 0, caption: null }]);
    const ingestor = new RabbitEvidenceIngestor(harness.db as never);
    const at = new Date();
    let leveled = false;
    for (let index = 0; index < 4; index += 1) {
      const changes = await ingestor.record({ ownerId: OWNER, rabbitId: pixel.id, areas: ["Frontend"], kind: "pr_merged_clean",
        dedupeKey: `pr:${index}`, caption: `+1 level: ${index + 1} PRs merged without fixes`, observedAt: at });
      leveled ||= changes.some((change) => change.leveledUp);
    }
    expect(leveled).toBe(true);
    expect((await skills(harness, pixel.id))[0]).toMatchObject({ area: "Frontend", level: 2, points: 12, caption: "+1 level: 4 PRs merged without fixes" });
  });

  it("ignores a duplicate dedupe key and keeps levels after pruning old evidence", async () => {
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 1);
    const ingestor = new RabbitEvidenceIngestor(harness.db as never);
    const old = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);
    expect(await ingestor.record({ ownerId: OWNER, rabbitId: pixel.id, areas: ["Code review"], kind: "review_accepted", dedupeKey: "rv:1", observedAt: old })).toHaveLength(1);
    expect(await ingestor.record({ ownerId: OWNER, rabbitId: pixel.id, areas: ["Code review"], kind: "review_accepted", dedupeKey: "rv:1", observedAt: old })).toHaveLength(0);
    expect(await ingestor.prune(new Date())).toBe(1);
    expect((await skills(harness, pixel.id)).find((skill) => skill.area === "Code review")).toMatchObject({ points: 2, level: 1 });
  });

  it("has no route that accepts client-supplied points", async () => {
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 1);
    for (const path of [`/api/rabbits/${pixel.id}/skills`, `/api/rabbits/${pixel.id}/evidence`]) {
      const response = await harness.request(path, { method: "POST", body: JSON.stringify({ area: "Frontend", points: 500 }), headers: { "content-type": "application/json" } });
      expect(response.status, path).toBe(404);
    }
  });
});

describe("activity (FR-19, 3d.3)", () => {
  it("lists runs newest first with trigger, result and pending approval, 50 per page", async () => {
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 1);
    await insertChat(harness.db, "chat_activity01", OWNER);
    for (let index = 0; index < 52; index += 1) {
      await sql`INSERT INTO bot_tasks (task_id, owner_id, bot_id, chat_id, status, budget, active_ms, created_at, updated_at)
        VALUES (${`task_act${String(index).padStart(5, "0")}`}, ${OWNER}, ${pixel.id}, 'chat_activity01', 'completed', '{}'::jsonb, ${index * 10},
          now() - ${`${52 - index} minutes`}::interval, now())`.execute(harness.db);
    }
    await sql`INSERT INTO bot_interactions (interaction_id, owner_id, bot_id, chat_id, task_id, kind, payload, responder_actor_id, blocking, status, expires_at, created_at)
      VALUES ('in_activity001', ${OWNER}, ${pixel.id}, 'chat_activity01', 'task_act00051', 'approval', '{}'::jsonb, ${OWNER}, true, 'pending', now() + interval '1 hour', now())`.execute(harness.db);
    const first = RabbitActivityResponseSchema.parse(await (await harness.request(`/api/rabbits/${pixel.id}/activity`)).json());
    expect(first.runs).toHaveLength(50);
    expect(first.runs[0]).toMatchObject({ taskId: "task_act00051", trigger: "chat", status: "completed", pendingApproval: true, tookMs: 510 });
    const second = RabbitActivityResponseSchema.parse(await (await harness.request(`/api/rabbits/${pixel.id}/activity?cursor=${first.nextCursor}`)).json());
    expect(second.runs.map((run) => run.taskId)).toEqual(["task_act00001", "task_act00000"]);
    expect(second.runs[1]!.tookMs).toBeNull();
    expect(second.nextCursor).toBeNull();
    expect((await harness.request(`/api/rabbits/${pixel.id}/activity`, { user: OTHER })).status).toBe(404);
    expect((await harness.request(`/api/rabbits/${pixel.id}/activity?cursor=%21%21`)).status).toBe(400);
  });
});

describe("Needs you items (FR-15, R.10)", () => {
  it("lists one item per blocking condition, each with exactly one fix, and never expired ones", async () => {
    const { RabbitNeedsYouResponseSchema } = await import("../../../packages/contracts/src/rabbits/index.js");
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 1);
    await insertChat(harness.db, "chat_needsyou01", OWNER);
    await sql`INSERT INTO bot_tasks (task_id, owner_id, bot_id, chat_id, status, blocked_reason, budget, created_at, updated_at)
      VALUES ('task_ny000001', ${OWNER}, ${pixel.id}, 'chat_needsyou01', 'waiting_person', NULL, '{}'::jsonb, now(), now()),
             ('task_ny000002', ${OWNER}, ${pixel.id}, 'chat_needsyou01', 'blocked', 'budget_exhausted', '{}'::jsonb, now(), now())`.execute(harness.db);
    await sql`INSERT INTO bot_interactions (interaction_id, owner_id, bot_id, chat_id, task_id, kind, payload, responder_actor_id, blocking, status, expires_at, created_at, resolved_at)
      VALUES ('in_needsyou001', ${OWNER}, ${pixel.id}, 'chat_needsyou01', 'task_ny000001', 'approval', ${JSON.stringify({ preview: "Merge PR #42 into main" })}::jsonb, ${OWNER}, true, 'pending', now() + interval '1 hour', now(), NULL),
             ('in_needsyou002', ${OWNER}, ${pixel.id}, 'chat_needsyou01', 'task_ny000001', 'question', '{}'::jsonb, ${OWNER}, true, 'expired', now() + interval '1 hour', now() - interval '1 minute', now())`.execute(harness.db);
    const items = RabbitNeedsYouResponseSchema.parse(await (await harness.request(`/api/rabbits/${pixel.id}/needs/items`)).json()).items;
    expect(items.map((item) => [item.itemId, item.fix.kind])).toEqual([["in_needsyou001", "approve"], ["task_ny000002", "raise_budget"]]);
    expect(items[0]).toMatchObject({ need: "permissions", title: "Approve before it continues", cause: "Merge PR #42 into main",
      fix: { chatId: "chat_needsyou01", interactionId: "in_needsyou001", baseRevision: 1 } });
    expect(items[1]).toMatchObject({ need: "budget", title: "Out of budget for today" });
    expect((await harness.request(`/api/rabbits/${pixel.id}/needs/items`, { user: OTHER })).status).toBe(404);
  });
});
