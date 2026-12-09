import { sql } from "kysely";
import { afterEach, describe, expect, it } from "vitest";
import {
  RabbitConflictBodySchema, RabbitNeedGrantResponseSchema, RabbitNeedSnoozeResponseSchema, RabbitNeedsYouResponseSchema,
  RabbitProfileResponseSchema,
} from "../../../packages/contracts/src/rabbits/index.js";
import { githubApprovalPreview } from "../../../packages/gateway/src/bots/github-developer-tools.js";
import { integrationApprovalPreview } from "../../../packages/gateway/src/bots/integration-tools.js";
import { createRabbitActionGate } from "../../../packages/gateway/src/rabbits/action-gate.js";
import { createRabbitActionPolicy } from "../../../packages/gateway/src/rabbits/action-policy.js";
import { insertChat } from "../bots/bot-state-support.js";
import { createRabbitHarness, OTHER, OWNER } from "./support.js";

type Harness = Awaited<ReturnType<typeof createRabbitHarness>>;
type RequestOptions = Parameters<Harness["request"]>[1];
let harness: Harness | undefined;
afterEach(async () => { await harness?.close(); harness = undefined; });

const CHAT = "chat_needsgrant1";
const pushArgs = { action: "push", path: "matrix-os", expectedHead: "a".repeat(40) } as const;
const commitArgs = { action: "commit", path: "matrix-os", expectedHead: "a".repeat(40), files: ["ci.yml"], message: "Fix CI" } as const;
const plan = { account: "octo-owner", repository: "acme/matrix-os", branch: "matrix/fix-ci" };

/** The payload a real `github.developer` approval stores: the tool's own preview of the exact call. */
const githubApproval = (args: typeof pushArgs | typeof commitArgs) => ({
  kind: "approval", tool: "github.developer", argsDigest: "c".repeat(64), audience: "direct", policyRevision: 1,
  preview: githubApprovalPreview(plan, args),
});
/** The payload a real `integration.call` approval stores. */
const integrationApproval = (service: string, action: string, params: Record<string, unknown>) => ({
  kind: "approval", tool: "integration.call", argsDigest: "d".repeat(64), account: { service, label: "Work" }, audience: "direct", policyRevision: 1,
  preview: integrationApprovalPreview({ service, action, params }, "Work"),
});

function post(h: Harness, path: string, body: unknown, options?: RequestOptions) {
  const headers = new Headers(options?.headers);
  headers.set("content-type", "application/json");
  return h.request(path, { ...options, method: "POST", body: JSON.stringify(body), headers });
}
const getProfile = async (h: Harness, rabbitId: string) =>
  RabbitProfileResponseSchema.parse(await (await h.request(`/api/rabbits/${rabbitId}/profile`)).json()).profile;
const getItems = async (h: Harness, rabbitId: string, options?: RequestOptions) => {
  const response = await h.request(`/api/rabbits/${rabbitId}/needs/items`, options);
  expect(response.status).toBe(200);
  return RabbitNeedsYouResponseSchema.parse(await response.json()).items;
};
const interactionStatus = async (h: Harness, id: string) =>
  (await sql<{ status: string }>`SELECT status FROM bot_interactions WHERE interaction_id = ${id}`.execute(h.db)).rows[0]?.status;

async function seed(h: Harness, botId: string, rows: Array<{ id: string; task: string; payload?: unknown; kind?: string }>, ownerId = OWNER, chatId = CHAT) {
  await insertChat(h.db as never, chatId, ownerId);
  for (const row of rows) {
    await sql`INSERT INTO bot_tasks (task_id, owner_id, bot_id, chat_id, status, budget, active_ms, created_at, updated_at)
      VALUES (${row.task}, ${ownerId}, ${botId}, ${chatId}, 'waiting_person', '{}'::jsonb, 10, now(), now())`.execute(h.db);
    await sql`INSERT INTO bot_interactions (interaction_id, owner_id, bot_id, chat_id, task_id, kind, payload, responder_actor_id, blocking, status, expires_at, created_at)
      VALUES (${row.id}, ${ownerId}, ${botId}, ${chatId}, ${row.task}, ${row.kind ?? "approval"}, ${JSON.stringify(row.payload ?? {})}::jsonb, ${ownerId}, true, 'pending',
        now() + interval '2 hours', now() - interval '5 minutes')`.execute(h.db);
  }
}

async function withPendingPush(options: Parameters<typeof createRabbitHarness>[0] = {}) {
  const h = await createRabbitHarness(options);
  const medic = await h.createAgent(OWNER, "Medic", 1);
  return { h, medic };
}

describe("R.10 grant line (FR-15, FR-16)", () => {
  it("offers Grant and continue for a push, with a grant line made of allowlisted words and the rabbit's name", async () => {
    const { h, medic } = await withPendingPush(); harness = h;
    await seed(h, medic.id, [
      { id: "in_grantpush01", task: "task_grantpush1", payload: githubApproval(pushArgs) },
      { id: "in_grantask001", task: "task_grantask01", kind: "question", payload: { kind: "question", questions: [] } },
    ]);
    const items = await getItems(h, medic.id);
    const push = items.find((item) => item.itemId === "in_grantpush01")!;
    expect(push.fix).toMatchObject({ kind: "approve", interactionId: "in_grantpush01", baseRevision: 1 });
    expect(push.fix.grant).toEqual({ persistent: true, actionClasses: ["push_code"], label: "Allow pushing code for Medic only" });
    // The line never repeats the call's arguments.
    expect(push.fix.grant!.label).not.toContain("matrix-os");
    // Items that are not approvals keep their one fix and get no grant line.
    expect(items.find((item) => item.itemId === "in_grantask001")!.fix).toEqual({ kind: "answer", chatId: CHAT });
  });

  it.each([
    // A commit stays in the rabbit's own workspace: no rabbit rule names it, so there is nothing to keep allowing.
    ["a commit", githubApproval(commitArgs), "unclassified"],
    ["a calendar change that reaches nobody", integrationApproval("google_calendar", "create_event", { summary: "Focus", start: "2026-12-09T09:00:00Z", end: "2026-12-09T10:00:00Z" }), "unclassified"],
    // A message to people outside is approved one by one; a single click never opens that class.
    ["an email", integrationApproval("gmail", "send_email", { to: "a@example.com", subject: "Hi", body: "Hello" }), "risky"],
    // A preview the server cannot read back as a call is never guessed at.
    ["an unreadable preview", { ...githubApproval(pushArgs), preview: "Push to main" }, "unclassified"],
  ] as const)("offers Grant once only for %s and refuses a standing rule for it", async (_name, payload, reason) => {
    const { h, medic } = await withPendingPush(); harness = h;
    await seed(h, medic.id, [{ id: "in_grantonce01", task: "task_grantonce1", payload }]);
    const [item] = await getItems(h, medic.id);
    expect(item!.fix.grant).toEqual({ persistent: false, actionClasses: [], label: "Allow this one step for Medic", onceOnly: reason });
    const { revision } = await getProfile(h, medic.id);
    const response = await post(h, `/api/rabbits/${medic.id}/needs/items/in_grantonce01/grant`, { baseRevision: revision });
    expect(response.status).toBe(400);
    expect(await getProfile(h, medic.id)).toMatchObject({ revision, actionOverrides: {} });
  });

  it("offers Grant once only when the owner said Never for that class on this rabbit", async () => {
    const { h, medic } = await withPendingPush(); harness = h;
    await seed(h, medic.id, [{ id: "in_grantdeny01", task: "task_grantdeny1", payload: githubApproval(pushArgs) }]);
    const profile = await getProfile(h, medic.id);
    const never = await post(h, `/api/rabbits/${medic.id}/autonomy`, { baseRevision: profile.revision, autonomy: "ask_risky", overrides: { push_code: { rule: "deny" } } });
    expect(never.status).toBe(200);
    const [item] = await getItems(h, medic.id);
    expect(item!.fix.grant).toMatchObject({ persistent: false, onceOnly: "rules" });
    const response = await post(h, `/api/rabbits/${medic.id}/needs/items/in_grantdeny01/grant`, { baseRevision: profile.revision + 1 });
    expect(response.status).toBe(400);
    expect((await getProfile(h, medic.id)).actionOverrides).toEqual({ push_code: { rule: "deny" } });
  });
});

describe("R.10 Grant and continue", () => {
  it("saves exactly one Allow for the class of the pending call, which the runtime then stops asking about", async () => {
    const { h, medic } = await withPendingPush(); harness = h;
    await seed(h, medic.id, [{ id: "in_grantpush01", task: "task_grantpush1", payload: githubApproval(pushArgs) }]);
    const before = await getProfile(h, medic.id);
    const gate = createRabbitActionGate(createRabbitActionPolicy(h.db), { enabled: async () => true });
    const binding = { ownerId: OWNER, botId: medic.id, runId: "run_1" } as never;
    const call = { capability: "github.developer", args: pushArgs } as never;
    expect(await gate.standing(binding, call)).toBe(false);

    const path = `/api/rabbits/${medic.id}/needs/items/in_grantpush01/grant`;
    // The class comes from the pending call: a client cannot name one.
    expect((await post(h, path, { baseRevision: before.revision, actionClass: "push_main" })).status).toBe(400);
    const response = await post(h, path, { baseRevision: before.revision });
    expect(response.status).toBe(200);
    const granted = RabbitNeedGrantResponseSchema.parse(await response.json());
    expect(granted.added).toEqual(["push_code"]);
    expect(granted.profile).toMatchObject({ revision: before.revision + 1, autonomy: before.autonomy, actionOverrides: { push_code: { rule: "allow" } } });
    expect(Object.keys(granted.profile.actionOverrides)).toEqual(["push_code"]);
    expect(await gate.standing(binding, call)).toBe(true);
    // The pending call is not decided here: it is approved through its interaction, like Grant once.
    expect(await interactionStatus(h, "in_grantpush01")).toBe("pending");

    // Repeating the click after a lost reply changes nothing, even with the revision it was first made against.
    const again = await post(h, path, { baseRevision: before.revision });
    expect(again.status).toBe(200);
    expect(RabbitNeedGrantResponseSchema.parse(await again.json())).toMatchObject({ added: [], profile: { revision: before.revision + 1 } });
  });

  it("keeps the rules the owner already set and answers a stale revision with the current profile", async () => {
    const { h, medic } = await withPendingPush(); harness = h;
    await seed(h, medic.id, [{ id: "in_grantpush01", task: "task_grantpush1", payload: githubApproval(pushArgs) }]);
    const first = await getProfile(h, medic.id);
    const set = await post(h, `/api/rabbits/${medic.id}/autonomy`, { baseRevision: first.revision, autonomy: "ask_all", overrides: { send_message: { rule: "deny" } } });
    expect(set.status).toBe(200);
    const path = `/api/rabbits/${medic.id}/needs/items/in_grantpush01/grant`;
    const stale = await post(h, path, { baseRevision: first.revision });
    expect(stale.status).toBe(409);
    expect(RabbitConflictBodySchema.parse(await stale.json()).current)
      .toMatchObject({ revision: first.revision + 1, actionOverrides: { send_message: { rule: "deny" } } });
    const fresh = await post(h, path, { baseRevision: first.revision + 1 });
    expect(fresh.status).toBe(200);
    expect((await getProfile(h, medic.id))).toMatchObject({
      revision: first.revision + 2, autonomy: "ask_all", actionOverrides: { send_message: { rule: "deny" }, push_code: { rule: "allow" } },
    });
  });

  it.each([
    ["a write token", { scopes: "rabbits.write" }],
    ["an admin token", { scopes: "rabbits.read,rabbits.write,rabbits.admin" }],
    ["a configured identity", { headers: { "x-test-source": "configured-container" } }],
  ] as const)("refuses %s: only the owner's own session grants", async (_caller, options) => {
    const { h, medic } = await withPendingPush(); harness = h;
    await seed(h, medic.id, [{ id: "in_grantpush01", task: "task_grantpush1", payload: githubApproval(pushArgs) }]);
    const { revision } = await getProfile(h, medic.id);
    const response = await post(h, `/api/rabbits/${medic.id}/needs/items/in_grantpush01/grant`, { baseRevision: revision }, options);
    expect(response.status).toBe(403);
    expect(await getProfile(h, medic.id)).toMatchObject({ revision, actionOverrides: {} });
  });

  it("never grants from another owner's, another rabbit's, a decided or an expired approval", async () => {
    const { h, medic } = await withPendingPush(); harness = h;
    const scout = await h.createAgent(OWNER, "Scout", 2);
    const theirs = await h.createAgent(OTHER, "Mole", 3);
    await seed(h, medic.id, [
      { id: "in_grantpush01", task: "task_grantpush1", payload: githubApproval(pushArgs) },
      { id: "in_grantdone01", task: "task_grantdone1", payload: githubApproval(pushArgs) },
      { id: "in_grantlate01", task: "task_grantlate1", payload: githubApproval(pushArgs) },
    ]);
    await sql`UPDATE bot_interactions SET status = 'resolved', resolution = '{"decision":"approve"}'::jsonb, resolved_at = now() WHERE interaction_id = 'in_grantdone01'`.execute(h.db);
    await sql`UPDATE bot_interactions SET expires_at = now() - interval '1 minute' WHERE interaction_id = 'in_grantlate01'`.execute(h.db);
    const { revision } = await getProfile(h, medic.id);
    const scoutRevision = (await getProfile(h, scout.id)).revision;
    const body = { baseRevision: revision };
    expect((await post(h, `/api/rabbits/${medic.id}/needs/items/in_grantpush01/grant`, body, { user: OTHER })).status).toBe(404);
    expect((await post(h, `/api/rabbits/${theirs.id}/needs/items/in_grantpush01/grant`, body, { user: OTHER })).status).toBe(404);
    expect((await post(h, `/api/rabbits/${scout.id}/needs/items/in_grantpush01/grant`, { baseRevision: scoutRevision })).status).toBe(404);
    expect((await post(h, `/api/rabbits/${medic.id}/needs/items/in_grantdone01/grant`, body)).status).toBe(404);
    expect((await post(h, `/api/rabbits/${medic.id}/needs/items/in_grantlate01/grant`, body)).status).toBe(404);
    expect((await post(h, `/api/rabbits/${medic.id}/needs/items/in_missing00001/grant`, body)).status).toBe(404);
    expect((await post(h, `/api/rabbits/${medic.id}/needs/items/not-an-item/grant`, body)).status).toBe(400);
    expect(await getProfile(h, medic.id)).toMatchObject({ revision, actionOverrides: {} });
    expect(await getProfile(h, scout.id)).toMatchObject({ revision: scoutRevision, actionOverrides: {} });
  });
});

describe("R.10 Ask me later", () => {
  it("hides the item from Needs you for an hour, leaves the approval pending, and shows it again afterwards", async () => {
    const { h, medic } = await withPendingPush(); harness = h;
    await seed(h, medic.id, [
      { id: "in_snoozeone01", task: "task_snoozeone1", payload: githubApproval(pushArgs) },
      { id: "in_snoozetwo01", task: "task_snoozetwo1", payload: githubApproval(pushArgs) },
    ]);
    await sql`INSERT INTO bot_tasks (task_id, owner_id, bot_id, chat_id, status, blocked_reason, budget, active_ms, created_at, updated_at)
      VALUES ('task_snoozeblk1', ${OWNER}, ${medic.id}, ${CHAT}, 'blocked', 'budget_exhausted', '{}'::jsonb, 10, now(), now())`.execute(h.db);
    expect((await getItems(h, medic.id)).map((item) => item.itemId)).toEqual(["in_snoozeone01", "in_snoozetwo01", "task_snoozeblk1"]);

    const started = Date.now();
    const response = await post(h, `/api/rabbits/${medic.id}/needs/items/in_snoozeone01/snooze`, {});
    expect(response.status).toBe(200);
    const snoozed = RabbitNeedSnoozeResponseSchema.parse(await response.json());
    expect(snoozed.itemId).toBe("in_snoozeone01");
    expect(Date.parse(snoozed.snoozedUntil) - started).toBeGreaterThan(59 * 60_000);
    expect(Date.parse(snoozed.snoozedUntil) - started).toBeLessThan(61 * 60_000);
    // A blocked task can wait too.
    expect((await post(h, `/api/rabbits/${medic.id}/needs/items/task_snoozeblk1/snooze`, {})).status).toBe(200);
    // Reloading reads the same answer: it is stored, not remembered by the page.
    expect((await getItems(h, medic.id)).map((item) => item.itemId)).toEqual(["in_snoozetwo01"]);
    expect(await interactionStatus(h, "in_snoozeone01")).toBe("pending");

    await sql`UPDATE rabbit_need_snoozes SET snoozed_until = now() - interval '1 second' WHERE item_id = 'in_snoozeone01'`.execute(h.db);
    expect((await getItems(h, medic.id)).map((item) => item.itemId)).toEqual(["in_snoozeone01", "in_snoozetwo01"]);
    // Snoozing again starts a new hour and clears what has run out.
    expect((await post(h, `/api/rabbits/${medic.id}/needs/items/in_snoozetwo01/snooze`, {})).status).toBe(200);
    const rows = await sql<{ item_id: string }>`SELECT item_id FROM rabbit_need_snoozes ORDER BY item_id`.execute(h.db);
    expect(rows.rows.map((row) => row.item_id)).toEqual(["in_snoozetwo01", "task_snoozeblk1"]);
  });

  it("snoozes only the caller's own listed items", async () => {
    const { h, medic } = await withPendingPush(); harness = h;
    const scout = await h.createAgent(OWNER, "Scout", 2);
    await seed(h, medic.id, [{ id: "in_snoozeone01", task: "task_snoozeone1", payload: githubApproval(pushArgs) }]);
    expect((await post(h, `/api/rabbits/${medic.id}/needs/items/in_snoozeone01/snooze`, {}, { user: OTHER })).status).toBe(404);
    expect((await post(h, `/api/rabbits/${scout.id}/needs/items/in_snoozeone01/snooze`, {})).status).toBe(404);
    expect((await post(h, `/api/rabbits/${medic.id}/needs/items/in_missing00001/snooze`, {})).status).toBe(404);
    expect((await post(h, `/api/rabbits/${medic.id}/needs/items/in_snoozeone01/snooze`, { minutes: 100000 })).status).toBe(400);
    expect((await post(h, `/api/rabbits/${medic.id}/needs/items/in_snoozeone01/snooze`, {}, { scopes: "rabbits.read" })).status).toBe(403);
    expect((await getItems(h, medic.id)).map((item) => item.itemId)).toEqual(["in_snoozeone01"]);
  });
});

describe("R.10 fixes behind the rabbits flag", () => {
  it("answers unavailable for grant and snooze while rabbits are off", async () => {
    harness = await createRabbitHarness({ env: { MATRIX_FLAGS: "studio_v2" } });
    for (const [action, body] of [["grant", { baseRevision: 1 }], ["snooze", {}]] as const) {
      const response = await post(harness, `/api/rabbits/bot_aaaaaaaaaaaaaaaa/needs/items/in_grantpush01/${action}`, body);
      expect(response.status, action).toBe(503);
      expect(await response.json()).toMatchObject({ code: "unavailable" });
    }
  });
});
