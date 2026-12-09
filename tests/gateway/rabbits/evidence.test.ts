import { sql } from "kysely";
import { afterEach, describe, expect, it } from "vitest";
import { RabbitActivityResponseSchema, RabbitSkillsResponseSchema } from "../../../packages/contracts/src/rabbits/index.js";
import { insertChat } from "../bots/bot-state-support.js";
import { createRabbitHarness, OTHER, OWNER } from "./support.js";

type Harness = Awaited<ReturnType<typeof createRabbitHarness>>;
let harness: Harness | undefined;
afterEach(async () => { await harness?.close(); harness = undefined; });

/** A canonical bot approval payload (the same shape the broker stores). */
const approvalPayload = (preview: string, service = "github") => ({
  kind: "approval", tool: "integration.call", argsDigest: "c".repeat(64), account: { service, label: "Work" }, audience: "direct", preview, policyRevision: 1,
});

const skills = async (h: Harness, id: string) => RabbitSkillsResponseSchema.parse(await (await h.request(`/api/rabbits/${id}/skills`)).json()).skills;

describe("measured skills (A6)", () => {
  it("shows each hatch skill area at Level 1 with no fill until measured evidence exists", async () => {
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 1);
    await harness.request("/api/rabbits");
    await sql`UPDATE rabbit_profiles SET skill_areas = ARRAY['Frontend'] WHERE rabbit_id = ${pixel.id}`.execute(harness.db);
    expect(await skills(harness, pixel.id)).toEqual([{ area: "Frontend", level: 1, progress: 0, points: 0, caption: null }]);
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

  it("opens one run with its tool steps and pending approval, owner-scoped, never its arguments (Codex r5 P1-6)", async () => {
    const { RabbitRunDetailSchema } = await import("../../../packages/contracts/src/rabbits/index.js");
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 1);
    const scout = await harness.createAgent(OWNER, "Scout", 2);
    await insertChat(harness.db, "chat_rundetail1", OWNER);
    await sql`INSERT INTO bot_tasks (task_id, owner_id, bot_id, chat_id, status, budget, active_ms, created_at, updated_at)
      VALUES ('task_detail001', ${OWNER}, ${pixel.id}, 'chat_rundetail1', 'completed', '{}'::jsonb, 1200, now() - interval '5 minutes', now())`.execute(harness.db);
    const steps: Array<[string, string, string, string]> = [
      ["ckpt_detail0001", "integration.describe", "read", "observed_complete"],
      ["ckpt_detail0002", "github.developer", "write", "dispatched"],
    ];
    for (const [index, [id, capability, effect, phase]] of steps.entries()) {
      await sql`INSERT INTO bot_tool_checkpoints (checkpoint_id, owner_id, task_id, run_id, tool_call_id, action, action_hash, effect_class, phase, created_at, updated_at)
        VALUES (${id}, ${OWNER}, 'task_detail001', 'run_detail1', ${`call_${index}`},
          ${JSON.stringify({ capability, argsHash: "a".repeat(64), secret: "sk-should-never-leave" })}::jsonb, ${"b".repeat(64)}, ${effect}, ${phase},
          now() - ${`${4 - index} minutes`}::interval, now())`.execute(harness.db);
    }
    await sql`INSERT INTO bot_interactions (interaction_id, owner_id, bot_id, chat_id, task_id, kind, payload, responder_actor_id, blocking, status, expires_at, created_at)
      VALUES ('in_detail00001', ${OWNER}, ${pixel.id}, 'chat_rundetail1', 'task_detail001', 'approval', ${JSON.stringify(approvalPayload("Push fix/header"))}::jsonb,
        ${OWNER}, true, 'pending', now() + interval '1 hour', now())`.execute(harness.db);

    const response = await harness.request(`/api/rabbits/${pixel.id}/activity/task_detail001`);
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).not.toContain("sk-should-never-leave");
    expect(body).not.toContain("argsHash");
    const detail = RabbitRunDetailSchema.parse(JSON.parse(body));
    expect(detail.run).toMatchObject({ taskId: "task_detail001", status: "completed", pendingApproval: true, tookMs: 1200 });
    expect(detail.steps).toEqual([
      { capability: "integration.describe", effect: "read", phase: "observed_complete", at: expect.any(String) },
      { capability: "github.developer", effect: "write", phase: "dispatched", at: expect.any(String) },
    ]);
    expect(detail.approval).toEqual({ interactionId: "in_detail00001", chatId: "chat_rundetail1", baseRevision: expect.any(Number),
      review: { tool: "integration.call", account: { service: "github", label: "Work" }, audience: "direct", preview: "Push fix/header" } });

    // Another owner, another rabbit's run, and malformed IDs never read it.
    expect((await harness.request(`/api/rabbits/${pixel.id}/activity/task_detail001`, { user: OTHER })).status).toBe(404);
    expect((await harness.request(`/api/rabbits/${scout.id}/activity/task_detail001`)).status).toBe(404);
    expect((await harness.request(`/api/rabbits/${pixel.id}/activity/task_missing0001`)).status).toBe(404);
    expect((await harness.request(`/api/rabbits/${pixel.id}/activity/not-a-task`)).status).toBe(400);
  });
});

describe("approvals show everything they authorize (Codex r6 P0, P1-5)", () => {
  const attendees = Array.from({ length: 30 }, (_, index) => `guest${index}@example.com`).join(", ");
  const longPreview = `Create the event "Launch review" and email every attendee: ${attendees}`;

  async function seed(h: Harness, botId: string, rows: Array<{ id: string; task: string; payload: unknown; expires: string }>) {
    await insertChat(h.db, "chat_review0001", OWNER);
    for (const task of new Set(rows.map((row) => row.task))) {
      await sql`INSERT INTO bot_tasks (task_id, owner_id, bot_id, chat_id, status, budget, active_ms, created_at, updated_at)
        VALUES (${task}, ${OWNER}, ${botId}, 'chat_review0001', 'waiting_person', '{}'::jsonb, 10, now(), now())`.execute(h.db);
    }
    for (const row of rows) {
      await sql`INSERT INTO bot_interactions (interaction_id, owner_id, bot_id, chat_id, task_id, kind, payload, responder_actor_id, blocking, status, expires_at, created_at)
        VALUES (${row.id}, ${OWNER}, ${botId}, 'chat_review0001', ${row.task}, 'approval', ${JSON.stringify(row.payload)}::jsonb, ${OWNER}, true, 'pending',
          now() + ${row.expires}::interval, now() - interval '2 hours')`.execute(h.db);
    }
  }

  it("returns the full action, never a cut preview, from both Needs you and the run detail", async () => {
    const { RabbitNeedsYouResponseSchema, RabbitRunDetailSchema } = await import("../../../packages/contracts/src/rabbits/index.js");
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 1);
    await seed(harness, pixel.id, [{ id: "in_review00001", task: "task_review001", payload: approvalPayload(longPreview, "google_calendar"), expires: "1 hour" }]);
    const review = { tool: "integration.call", account: { service: "google_calendar", label: "Work" }, audience: "direct", preview: longPreview };
    const items = RabbitNeedsYouResponseSchema.parse(await (await harness.request(`/api/rabbits/${pixel.id}/needs/items`)).json()).items;
    expect(items[0]!.fix).toMatchObject({ kind: "approve", interactionId: "in_review00001", review });
    const detail = RabbitRunDetailSchema.parse(await (await harness.request(`/api/rabbits/${pixel.id}/activity/task_review001`)).json());
    expect(detail.approval?.review).toEqual(review);
  });

  it("sends an action too large to show inline to its chat instead of one-click Approve", async () => {
    const { RabbitNeedsYouResponseSchema, RabbitRunDetailSchema } = await import("../../../packages/contracts/src/rabbits/index.js");
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 1);
    await seed(harness, pixel.id, [{ id: "in_review00002", task: "task_review002", payload: { ...approvalPayload("x".repeat(5000)), tool: "routine.activate" }, expires: "1 hour" }]);
    const items = RabbitNeedsYouResponseSchema.parse(await (await harness.request(`/api/rabbits/${pixel.id}/needs/items`)).json()).items;
    expect(items[0]!.fix.kind).toBe("approve");
    expect(items[0]!.fix.review).toBeUndefined();
    const detail = RabbitRunDetailSchema.parse(await (await harness.request(`/api/rabbits/${pixel.id}/activity/task_review002`)).json());
    expect(detail.approval).toMatchObject({ interactionId: "in_review00002", review: null });
  });

  it("never reports an expired approval as waiting, in the run list or the run detail", async () => {
    const { RabbitActivityResponseSchema, RabbitRunDetailSchema } = await import("../../../packages/contracts/src/rabbits/index.js");
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 1);
    await seed(harness, pixel.id, [{ id: "in_review00003", task: "task_review003", payload: approvalPayload("Merge PR #7"), expires: "-1 minute" }]);
    const list = RabbitActivityResponseSchema.parse(await (await harness.request(`/api/rabbits/${pixel.id}/activity`)).json());
    expect(list.runs[0]).toMatchObject({ taskId: "task_review003", pendingApproval: false });
    const detail = RabbitRunDetailSchema.parse(await (await harness.request(`/api/rabbits/${pixel.id}/activity/task_review003`)).json());
    expect(detail.run.pendingApproval).toBe(false);
    expect(detail.approval).toBeNull();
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
