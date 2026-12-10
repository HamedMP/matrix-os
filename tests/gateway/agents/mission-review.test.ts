import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APPROVAL_OPTIONS } from "@matrix-os/contracts/agents-orchestration";
import { bootstrapAgentsDatabase } from "../../../packages/gateway/src/agents/database.js";
import { AgentsError } from "../../../packages/gateway/src/agents/errors.js";
import { createBoardService } from "../../../packages/gateway/src/agents/mission/board-service.js";
import { classifySummary } from "../../../packages/gateway/src/agents/mission/command-kind.js";
import { bootstrapMissionDatabase, type MissionDatabase } from "../../../packages/gateway/src/agents/mission/database.js";
import { createMissionHumanRoutes } from "../../../packages/gateway/src/agents/mission/human-routes.js";
import { localFleetSource, registerMissionOperations, type MissionServices } from "../../../packages/gateway/src/agents/mission/operations.js";
import { createPagesService } from "../../../packages/gateway/src/agents/mission/pages-service.js";
import { createRulesService } from "../../../packages/gateway/src/agents/mission/rules-service.js";
import { clearOperationHandlers, createOperationHandlerLookup } from "../../../packages/gateway/src/public-api/operation-handlers.js";
import { createAgentsTestDb, createTestApprovalDecisions, OWNER } from "./support.js";

const NOW = new Date("2026-12-09T10:00:00.000Z");
let db: Kysely<MissionDatabase>;
let close: () => Promise<void>;
let approvalDecisions: ReturnType<typeof createTestApprovalDecisions>;

beforeEach(async () => {
  const test = await createAgentsTestDb();
  db = test.db as unknown as Kysely<MissionDatabase>;
  close = test.close;
  await bootstrapAgentsDatabase(test.db);
  await bootstrapMissionDatabase(db);
  approvalDecisions = createTestApprovalDecisions(test.db);
});
afterEach(async () => {
  clearOperationHandlers();
  approvalDecisions.close();
  await close();
});

async function addNode(id: string, name: string, extra: { deleted?: boolean } = {}) {
  await db.insertInto("agent_nodes").values({
    id, owner_id: OWNER, computer_id: "primary", workspace_id: "matrix-os", tab_id: `tab-${id}`, incarnation: "1", parent_node_id: null, space_id: null, name, labels: "[]",
    harness: "claude", template: null, placement: "tab", focus: false, pin_side: false, lifetime: "outlive", keep: false, state: "live", exit_code: null, created_by: "agent",
    depth: 0, display_name: null, pinned: false, archived_at: null, deleted_at: extra.deleted ? NOW : null, revision: 1, last_progress_at: NOW, created_at: NOW, finished_at: null,
  } as never).execute();
}

async function addApproval(nodeId: string, summary: string) {
  const id = randomUUID();
  const deadline = new Date(Date.now() + 60_000);
  await db.insertInto("agent_approvals").values({
    id, owner_id: OWNER, node_id: nodeId, workspace_id: "matrix-os", tab_id: `tab-${nodeId}`, harness: "claude", request_id: randomUUID(), session_generation: "g1",
    action_summary: summary, action_digest: "a".repeat(64), options: JSON.stringify(DEFAULT_APPROVAL_OPTIONS), state: "pending", decision: null, decided_via: null,
    client_request_id: null, revision: 1, hold_until: deadline, hook_lease_until: deadline, expires_at: deadline, created_at: NOW, decided_at: null, applied_at: null,
  }).execute();
  return id;
}

describe("Greptile #4264: approval summaries are display text", () => {
  // Fault: "Bash: git push origin main" slips past the hard-deny check because "Bash:" is read as the command.
  it("classifies the command inside a bridge summary and refuses truncated or multi-line ones as rules", () => {
    expect(classifySummary("Bash: git push origin main")).toMatchObject({ hardDeny: "git_push_protected" });
    expect(classifySummary("Bash: pnpm test")).toMatchObject({ kind: "run_tests", ruleable: true });
    expect(classifySummary("Edit: packages/ui/x.ts · 12 lines")).toMatchObject({ ruleable: false });
    expect(classifySummary(`Bash: pnpm test ${"x".repeat(190)}`)).toMatchObject({ ruleable: false });
  });

  it("makes a rule from a real bridge summary and refuses a session-wide yes for a summarized push", async () => {
    await addNode("node-ux", "ux-pass");
    const decide = vi.fn().mockResolvedValue({});
    const rules = createRulesService({ db, decisions: approvalDecisions.decisions, now: () => NOW });
    expect((await rules.create(OWNER, { approvalId: await addApproval("node-ux", "Bash: pnpm test tests/ui"), scope: "agent" }, "studio")).commandKind).toBe("run_tests");
    const pages = createPagesService({ db, decisions: { decide }, send: vi.fn(), now: () => NOW });
    const push = await addApproval("node-ux", "Bash: git push origin main");
    await expect(pages.decide(OWNER, push, "allow_session")).rejects.toMatchObject({ code: "invalid_request" });
    expect((await pages.activity(OWNER, { count: 0, uses: 0 })).approvals.find((entry) => entry.approvalId === push)).toMatchObject({ hardDeny: "git_push_protected" });
  });
});

describe("Greptile #4264: rules expire, results of deleted agents disappear", () => {
  it("leaves expired rules out of the list and the cap", async () => {
    await addNode("node-ux", "ux-pass");
    const rules = createRulesService({ db, decisions: approvalDecisions.decisions, now: () => NOW });
    await rules.create(OWNER, { approvalId: await addApproval("node-ux", "Bash: pnpm lint"), scope: "agent" }, "studio");
    const later = createRulesService({ db, decisions: approvalDecisions.decisions, now: () => new Date(NOW.getTime() + 31 * 86_400_000) });
    expect((await later.list(OWNER)).rules).toHaveLength(0);
  });

  it("keeps a deleted agent's results out of the mention picker", async () => {
    await addNode("node-gone", "ws-gone", { deleted: true });
    await db.insertInto("agent_blocks").values({ id: "b-g-1", owner_id: OWNER, lineage_id: "node-gone", parent_block_id: null, kind: "result", position: "a1",
      content: JSON.stringify({ resultKind: "pr", title: "Leases", body: "", testRun: null, pr: null }), revision: 0, created_at: NOW, archived_at: null } as never).execute();
    const pages = createPagesService({ db, decisions: { decide: vi.fn() }, send: vi.fn(), now: () => NOW });
    expect(await pages.search(OWNER, "Leases")).toEqual([]);
  });
});

describe("Greptile #4264: page messages", () => {
  // Fault: a failed delivery is reported as sent on retry, and the agent never gets it.
  it("retries delivery of a stored message under the same request id", async () => {
    await addNode("node-co", "coordinator");
    const send = vi.fn().mockRejectedValueOnce(new Error("pane gone")).mockResolvedValue(undefined);
    const pages = createPagesService({ db, decisions: { decide: vi.fn() }, send, now: () => NOW });
    const request = { lineageId: "node-co", text: "Status?", refs: [], clientRequestId: randomUUID() };
    await expect(pages.send(OWNER, request)).rejects.toBeTruthy();
    await pages.send(OWNER, request);
    await pages.send(OWNER, request);
    expect(send).toHaveBeenCalledTimes(2);
    expect((await pages.page(OWNER, "node-co")).blocks.filter((block) => block.kind === "message")).toHaveLength(1);
  });

  // Fault: positions stop growing after 64 messages, and later messages are never readable.
  it("keeps message order past 64 messages and shows the newest page with a cursor to older ones", async () => {
    await addNode("node-co", "coordinator");
    const pages = createPagesService({ db, decisions: { decide: vi.fn() }, send: vi.fn().mockResolvedValue(undefined), now: () => NOW });
    for (let i = 0; i < 205; i += 1) await pages.send(OWNER, { lineageId: "node-co", text: `m${i}`, refs: [], clientRequestId: randomUUID() });
    const latest = await pages.page(OWNER, "node-co");
    const texts = latest.blocks.map((block) => (block.kind === "message" ? block.text : ""));
    expect(texts.at(-1)).toBe("m204");
    expect(texts).toHaveLength(200);
    expect(latest.nextCursor).not.toBeNull();
    const older = await pages.page(OWNER, "node-co", latest.nextCursor!);
    expect(older.blocks.map((block) => (block.kind === "message" ? block.text : ""))).toEqual(["m0", "m1", "m2", "m3", "m4"]);
  });
});

describe("Greptile #4264: Board paging and totals", () => {
  async function addGoal(id: string, at: Date, patch: Record<string, unknown> = {}) {
    await db.insertInto("mission_goals").values({
      id, owner_id: OWNER, program_id: "p1", program_name: "P1", title: `Goal ${id}`, subtitle: "", spec_path: null, spec_state: "missing", spec_changed_at: null,
      computer_id: "primary", planned_layers: 0, layers: "[]", findings: "[]", qa: "[]", children: "[]", pr_line: null, ci: "unknown", last_activity: "", needs_you_count: 0,
      agent_count: 1, stall: "null", github_observed_at: NOW, revision: 0, created_at: at, updated_at: at, archived_at: null, ...patch,
    } as never).execute();
  }

  it("pages through every goal and counts states across the whole program", async () => {
    await addGoal("old-failed", new Date(NOW.getTime() - 86_400_000), { ci: "fail" });
    for (let i = 0; i < 3; i += 1) await addGoal(`g${i}`, new Date(NOW.getTime() - i * 1000));
    const board = createBoardService({ db, fleet: localFleetSource("primary"), now: () => NOW });
    const first = await board.listGoals(OWNER, { limit: 2 });
    expect(first.goals).toHaveLength(2);
    expect(first.program?.counts.failed).toBe(1);
    expect(first.nextCursor).not.toBeNull();
    const second = await board.listGoals(OWNER, { limit: 2, cursor: first.nextCursor! });
    expect(second.goals.map((goal) => goal.id)).toEqual(["g2", "old-failed"]);
    expect(second.nextCursor).toBeNull();
    await expect(board.listGoals(OWNER, { cursor: "not a cursor" })).rejects.toMatchObject({ code: "invalid_request" });
  });
});

describe("Greptile #4264: human-only acts need a browser session", () => {
  function services(): MissionServices {
    const decisions = { decide: vi.fn().mockResolvedValue({}) };
    return {
      ownerId: OWNER, board: createBoardService({ db, fleet: localFleetSource("primary") }),
      rules: createRulesService({ db, decisions: approvalDecisions.decisions }), pages: createPagesService({ db, decisions, send: vi.fn() }),
    };
  }

  // Fault: a CLI device-flow JWT approves a waiting prompt through the App OS path.
  it("refuses human-only operations on the App OS path even for a JWT owner", async () => {
    const s = services();
    registerMissionOperations({ services: async () => s, ownerIds: [OWNER], env: { NODE_ENV: "production" } });
    const lookup = createOperationHandlerLookup({ isEnabled: async () => true });
    const reply = await lookup("agents.activity.decide" as never)!({ userId: OWNER, source: "jwt" } as never, { approvalId: randomUUID(), decision: "allow_once" });
    expect(reply).toMatchObject({ ok: false, error: { code: "denied" } });
  });

  it("serves human-only acts on /api/agents/mission only to an interactive session, behind both flags", async () => {
    await addNode("node-ux", "ux-pass");
    const approvalId = await addApproval("node-ux", "Bash: pnpm test");
    let human = false;
    let mission = true;
    const app = new Hono();
    app.route("/api/agents", createMissionHumanRoutes({
      context: { authorize: async () => ({ ownerId: OWNER }) as never, isHuman: () => human },
      services: async () => services(), missionEnabled: async () => mission,
    }));
    const post = (path: string, body: unknown) => app.request(`/api/agents/mission/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await post("activity/decide", { approvalId, decision: "allow_once" })).status).toBe(403);
    human = true;
    expect((await post("activity/decide", { approvalId, decision: "allow_once" })).status).toBe(200);
    expect((await post("activity/decide", { approvalId, decision: "maybe" })).status).toBe(400);
    expect((await post("moves/start", { nodeIds: ["node-ux"], to: { harness: "codex", accountId: "a" }, clientRequestId: randomUUID() })).status).toBe(503);
    expect((await app.request("/api/agents/mission/activity/decide", { method: "POST", headers: { "content-type": "application/json" }, body: "x".repeat(70_000) })).status).toBe(413);
    mission = false;
    expect((await post("activity/decide", { approvalId, decision: "allow_once" })).status).toBe(503);
    void AgentsError;
  });
});
