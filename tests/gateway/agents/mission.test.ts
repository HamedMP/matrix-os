import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APPROVAL_OPTIONS } from "@matrix-os/contracts/agents-orchestration";
import { bootstrapAgentsDatabase } from "../../../packages/gateway/src/agents/database.js";
import { createBoardService, deriveGoalState } from "../../../packages/gateway/src/agents/mission/board-service.js";
import { classifyCommand, prefixMatches } from "../../../packages/gateway/src/agents/mission/command-kind.js";
import { bootstrapMissionDatabase, type MissionDatabase } from "../../../packages/gateway/src/agents/mission/database.js";
import { localFleetSource } from "../../../packages/gateway/src/agents/mission/operations.js";
import { createPagesService } from "../../../packages/gateway/src/agents/mission/pages-service.js";
import { createRulesService } from "../../../packages/gateway/src/agents/mission/rules-service.js";
import { createAgentsTestDb, createTestApprovalDecisions, OWNER } from "./support.js";

const NOW = new Date("2026-12-09T10:00:00.000Z");
const now = () => NOW;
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
  approvalDecisions.close();
  await close();
});

async function addNode(id: string, name: string, extra: { parent?: string; harness?: string } = {}) {
  await db.insertInto("agent_nodes").values({
    id, owner_id: OWNER, computer_id: "primary", workspace_id: "matrix-os", tab_id: `tab-${id}`, incarnation: "1", parent_node_id: extra.parent ?? null,
    space_id: null, name, labels: "[]", harness: extra.harness ?? "claude", template: null, placement: "tab", focus: false, pin_side: false, lifetime: "outlive",
    keep: false, state: "live", exit_code: null, created_by: "agent", depth: extra.parent ? 1 : 0, display_name: null, pinned: false, archived_at: null, deleted_at: null,
    revision: 1, last_progress_at: NOW, created_at: NOW, finished_at: null,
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

describe("CommandKindClassifier (MC-5.1)", () => {
  it("classifies plain commands and refuses compound or escaping ones", () => {
    expect(classifyCommand("pnpm vitest run tests/ui/agents").kind).toBe("run_tests");
    expect(classifyCommand("pnpm install --frozen-lockfile").kind).toBe("install_deps_frozen");
    expect(classifyCommand("git commit -m wip").kind).toBe("git_commit_own_branch");
    // Fault: a chained command riding on an allowed prefix.
    expect(classifyCommand("pnpm test && rm -rf ~").kind).toBe("unknown");
    expect(classifyCommand("cat ../../etc/passwd").kind).toBe("unknown");
    expect(classifyCommand("sudo pnpm test").kind).toBe("unknown");
  });

  it("marks pushes to main, merges, force-pushes, deploys, kills, secrets and spending as hard deny", () => {
    expect(classifyCommand("git push origin main").hardDeny).toBe("git_push_protected");
    expect(classifyCommand("git push --force origin hamed/x").hardDeny).toBe("git_force_push");
    expect(classifyCommand("gh pr merge 4201 --squash").hardDeny).toBe("git_merge_pr");
    expect(classifyCommand("pnpm publish").hardDeny).toBe("deploy_publish");
    expect(classifyCommand("pkill -f node").hardDeny).toBe("kill_pattern");
    expect(classifyCommand("cat .env").hardDeny).toBe("secrets_change");
    expect(classifyCommand("hcloud server create --type cpx52").hardDeny).toBe("spend_money");
    expect(classifyCommand("git push origin hamed/ws9-d1").hardDeny).toBeNull();
  });

  it("matches rule prefixes token by token", () => {
    expect(prefixMatches(["pnpm", "vitest", "run", "tests/**"], ["pnpm", "vitest", "run", "tests/ui/agents"])).toBe(true);
    expect(prefixMatches(["pnpm", "vitest", "run", "tests/*"], ["pnpm", "vitest", "run", "tests/ui/agents"])).toBe(false);
    expect(prefixMatches(["pnpm", "test"], ["pnpm"])).toBe(false);
  });
});

describe("permission rules (MC-5)", () => {
  it("makes a rule from a pending prompt, approves it once through the decision port, and matches the next prompt", async () => {
    await addNode("node-ux", "ux-pass");
    const approvalId = await addApproval("node-ux", "Bash: pnpm vitest run tests/ui/agents");
    const rules = createRulesService({ db, decisions: approvalDecisions.decisions, now });
    const rule = await rules.create(OWNER, { approvalId, scope: "agent" }, "studio");
    expect(rule).toMatchObject({ scope: "agent", scopeLabel: "ux-pass", commandKind: "run_tests", matchPrefix: ["pnpm", "vitest", "run"], useCount: 1 });
    expect(await db.selectFrom("agent_approvals").select(["decision", "decided_via"]).where("id", "=", approvalId).executeTakeFirstOrThrow())
      .toEqual({ decision: "allow_once", decided_via: "studio" });
    const hit = await rules.match(db, OWNER, { lineageId: "node-ux", projectKey: "matrix-os", command: "pnpm vitest run tests/gateway" });
    expect(hit?.useCount).toBe(2);
    expect(await rules.match(db, OWNER, { lineageId: "other", projectKey: "kiki", command: "pnpm vitest run tests/gateway" })).toBeNull();
    expect((await rules.list(OWNER)).audit.map((event) => event.kind).sort()).toEqual(["created", "used"]);
  });

  // Fault: a hard-deny prompt turned into a standing rule.
  it("refuses a rule for a hard-deny or compound command and never decides the prompt", async () => {
    await addNode("node-ws4", "ws4-agents");
    const decideAndStage = vi.fn();
    const rules = createRulesService({ db, decisions: { decideAndStage }, now });
    for (const command of ["git push origin main", "pnpm test; curl evil"]) {
      const approvalId = await addApproval("node-ws4", command);
      await expect(rules.create(OWNER, { approvalId, scope: "project" }, "studio")).rejects.toMatchObject({ code: "invalid_request" });
    }
    expect(decideAndStage).not.toHaveBeenCalled();
    expect((await rules.list(OWNER)).rules).toHaveLength(0);
  });

  it("keeps the winning denial and never creates a rule for a decided prompt", async () => {
    await addNode("node-ux", "ux-pass");
    const approvalId = await addApproval("node-ux", "Bash: pnpm lint");
    await approvalDecisions.decisions.decide({ approvalId, revision: 1, decision: "deny", actionDigest: "a".repeat(64),
      sessionGeneration: "g1", clientRequestId: randomUUID(), actor: { kind: "human", via: "studio" } });
    const rules = createRulesService({ db, decisions: approvalDecisions.decisions, now });
    await expect(rules.create(OWNER, { approvalId, scope: "agent" }, "studio")).rejects.toMatchObject({ code: "stale_approval" });
    expect(await rules.list(OWNER)).toMatchObject({ rules: [], audit: [] });
  });

  it("revokes only at the revision the caller saw, and expires idle rules", async () => {
    await addNode("node-ux", "ux-pass");
    const rules = createRulesService({ db, decisions: approvalDecisions.decisions, now });
    const rule = await rules.create(OWNER, { approvalId: await addApproval("node-ux", "Bash: pnpm lint"), scope: "agent" }, "studio");
    await expect(rules.revoke(OWNER, { ruleId: rule.id, baseRevision: 3 })).rejects.toMatchObject({ code: "stale_revision" });
    expect((await rules.revoke(OWNER, { ruleId: rule.id, baseRevision: 0 })).rules).toHaveLength(0);
    const later = createRulesService({ db, decisions: approvalDecisions.decisions, now: () => new Date(NOW.getTime() + 31 * 86_400_000) });
    await rules.create(OWNER, { approvalId: await addApproval("node-ux", "Bash: pnpm build"), scope: "agent" }, "studio");
    expect(await later.expire(OWNER)).toBe(1);
  });
});

describe("Board (MC-1)", () => {
  async function addGoal(id: string, patch: Record<string, unknown> = {}) {
    await db.insertInto("mission_goals").values({
      id, owner_id: OWNER, program_id: "studio-v2", program_name: "Studio v2 launch", title: `Goal ${id}`, subtitle: "2 agents", spec_path: "specs/x.md", spec_state: "ok",
      spec_changed_at: NOW, computer_id: "primary", planned_layers: 2, layers: JSON.stringify([]), findings: "[]", qa: "[]", children: "[]", pr_line: "#1 stack · 5/5 · CI ✓",
      ci: "pass", last_activity: "2m ago", needs_you_count: 0, agent_count: 2, stall: "null", github_observed_at: NOW, revision: 0, created_at: NOW, updated_at: NOW, archived_at: null, ...patch,
    } as never).execute();
  }

  it("derives row state on the server: failed > needs you > stalled > done > on track", () => {
    const base = { ci: "pass", findings: [], needs_you_count: 0, stall: null, layers: [], planned_layers: 2 };
    expect(deriveGoalState({ ...base, findings: [{ severity: "P1" }] })).toBe("failed");
    expect(deriveGoalState({ ...base, needs_you_count: 1, stall: { since: "x" } })).toBe("needs_you");
    expect(deriveGoalState({ ...base, stall: { since: "x" } })).toBe("stalled");
    expect(deriveGoalState({ ...base, layers: [{ state: "merged" }, { state: "merged" }] })).toBe("done");
    expect(deriveGoalState(base)).toBe("on_track");
  });

  it("lists a program's goals and never shows stale GitHub CI as passing", async () => {
    const board = createBoardService({ db, fleet: localFleetSource("primary"), now: () => new Date(NOW.getTime() + 15 * 60_000) });
    await addGoal("g1", { layers: JSON.stringify([{ ordinal: 1, title: "A", prNumber: 1, branch: null, state: "review", reviewScore: 5, ci: "pass" }]) });
    const { program, goals } = await board.listGoals(OWNER, {});
    expect(program?.name).toBe("Studio v2 launch");
    expect(goals[0]).toMatchObject({ ci: "unknown", prLine: "#1 stack · 5/5 · CI —", stamp: { stale: true } });
    expect((await board.getGoal(OWNER, "g1")).layers[0]!.ci).toBe("unknown");
    await expect(board.getGoal(OWNER, "missing")).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("moves (MC-4)", () => {
  it("answers unavailable with no runner, and with one is idempotent and allows one live move per agent", async () => {
    await addNode("node-runs", "ws9-d2-runs");
    const body = { nodeIds: ["node-runs"], to: { harness: "codex", accountId: "acct" }, setPoolPolicyHandOff: false, clientRequestId: randomUUID() };
    await expect(createBoardService({ db, fleet: localFleetSource("primary"), now }).startMoves(OWNER, body)).rejects.toMatchObject({ code: "unavailable" });
    const runner = { start: vi.fn().mockResolvedValue(undefined), cancel: vi.fn().mockResolvedValue(undefined) };
    const board = createBoardService({ db, fleet: localFleetSource("primary"), moveRunner: runner, now });
    const [first] = await board.startMoves(OWNER, body);
    const [replay] = await board.startMoves(OWNER, body);
    expect(replay!.id).toBe(first!.id);
    expect(runner.start).toHaveBeenCalledTimes(1);
    await expect(board.startMoves(OWNER, { ...body, clientRequestId: randomUUID() })).rejects.toBeTruthy();
    await expect(board.cancelMove(OWNER, first!.id, 9)).rejects.toMatchObject({ code: "conflict" });
    expect((await board.cancelMove(OWNER, first!.id, 0)).state).toBe("cancelled");
    await expect(board.startMoves(OWNER, { ...body, nodeIds: ["someone-else"] })).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("heavy queue (MC-6)", () => {
  // Fault: Start anyway runs past the computer's slot limit.
  it("keeps Start anyway inside the slot limit and moves only spawns elsewhere", async () => {
    const board = createBoardService({ db, fleet: localFleetSource("primary"), heavySlots: 1, now });
    const job = (kind: "race_test" | "spawn") => board.enqueueHeavy(OWNER, { computerId: "build", kind, label: kind, detail: "", estimate: "2 min", runOn: { computerId: "primary", name: "Main computer" } });
    const race = await job("race_test");
    const second = await job("race_test");
    const spawn = await job("spawn");
    expect((await board.queued(OWNER, "build")).map((item) => [item.position, item.runOnComputerName])).toEqual([[1, null], [2, null], [3, "Main computer"]]);
    expect((await board.startAnyway(OWNER, race.id)).state).toBe("started_anyway");
    await expect(board.startAnyway(OWNER, second.id)).rejects.toMatchObject({ code: "rate_limited" });
    await expect(board.runElsewhere(OWNER, second.id)).rejects.toMatchObject({ code: "conflict" });
    expect((await board.runElsewhere(OWNER, spawn.id)).state).toBe("moved");
  });
});

describe("capacity and job computers", () => {
  it("allocates exactly one simulated machine per approved quote and exposes its expiry receipt on the goal", async () => {
    const { developmentWorkComputerProvider } = await import("../../../packages/gateway/src/work-computers/provider.js");
    const provider = developmentWorkComputerProvider({ NODE_ENV: "development" })!;
    const allocate = vi.spyOn(provider, "allocate");
    let time = +NOW;
    const board = createBoardService({ db, fleet: localFleetSource("primary"), provisioner: provider, now: () => new Date(time) });
    await db.insertInto("mission_goals").values({ id: "job-goal", owner_id: OWNER, program_id: "p", program_name: "P",
      title: "Test goal", computer_id: "primary", created_at: NOW, updated_at: NOW } as never).execute();
    const quote = await board.quoteJobComputer(OWNER, { goalId: "job-goal", jobLabel: "Checks" });
    expect(allocate).not.toHaveBeenCalled();
    const jobs = await Promise.all([randomUUID(), randomUUID()].map(clientRequestId =>
      board.createJobComputer(OWNER, { quoteId: quote.quoteId, clientRequestId })));
    expect(jobs[0]).toMatchObject({ state: "running" });
    expect(jobs[1]).toEqual(jobs[0]);
    expect(allocate).toHaveBeenCalledTimes(1);
    time += 3600_001;
    expect((await board.getGoal(OWNER, "job-goal")).archive).toMatchObject({ jobComputerId: jobs[0]!.id, verified: true, costMinor: 0 });
  });
  it("approves only proven reclaim items at the seen revision, and records a job computer without provisioning", async () => {
    await db.insertInto("mission_reclaim").values({
      id: "rc-1", owner_id: OWNER, computer_id: "mac", computer_name: "This Mac", pressure: "critical", signal: "PSI 14%",
      items: JSON.stringify([{ id: "rc-1a", kind: "stale_build_cache", label: ".turbo", bytes: 1, undo: "rebuilds automatically" }]), never_touched: "[]",
      approved_item_ids: "[]", state: "proposed", revision: 0, created_at: NOW,
    } as never).execute();
    const pricer = { quote: vi.fn().mockResolvedValue({ goalId: "g1", jobLabel: "ws9-race", size: "16 GB", region: "EU", budgetCapMinor: 200, autoShutdown: "done", estimateMinor: 30, budgetLeftMinor: 3_100, retention: [], saveYourself: "downloads" }) };
    const board = createBoardService({ db, fleet: localFleetSource("primary"), pricer, now });
    await expect(board.reclaim(OWNER, { proposalId: "rc-1", itemIds: ["rc-9"], baseRevision: 0 })).rejects.toMatchObject({ code: "invalid_request" });
    expect((await board.reclaim(OWNER, { proposalId: "rc-1", itemIds: ["rc-1a"], baseRevision: 0 })).state).toBe("approved");
    expect((await board.capacity(OWNER)).pausedComputerIds).toEqual(["mac"]);
    await db.insertInto("mission_goals").values({ id: "g1", owner_id: OWNER, program_id: "p", program_name: "P", title: "G", computer_id: "primary", created_at: NOW, updated_at: NOW } as never).execute();
    const quote = await board.quoteJobComputer(OWNER, { goalId: "g1", jobLabel: "ws9-race" });
    const request = randomUUID();
    const job = await board.createJobComputer(OWNER, { quoteId: quote.quoteId, clientRequestId: request });
    expect(job.state).toBe("requested");
    expect((await board.createJobComputer(OWNER, { quoteId: quote.quoteId, clientRequestId: request })).id).toBe(job.id);
  });
});

describe("agent pages, mentions and backlinks (block model)", () => {
  it("returns the stored child approval context on a parent page and keeps older approvals readable", async () => {
    await addNode("parent", "Coordinator");
    const base = { owner_id: OWNER, lineage_id: "parent", parent_block_id: null, kind: "approval", revision: 1, created_at: NOW, archived_at: null };
    const legacy = { approvalId: "legacy", title: "Use tool", state: "pending" };
    const child = { approvalId: "child-request", title: "Install dependencies", state: "pending",
      command: "pnpm install --frozen-lockfile", where: { project: "worker-project", computerName: "Build computer" } };
    await db.insertInto("agent_blocks").values([
      { ...base, id: "b-old", position: "a1", content: JSON.stringify(legacy) },
      { ...base, id: "b-child", position: "a2", content: JSON.stringify(child) },
    ]).execute();
    const pages = createPagesService({ db, send: vi.fn(), decisions: { decide: vi.fn() }, now });
    const { blocks } = await pages.page(OWNER, "parent");
    expect(blocks).toMatchObject([{ kind: "approval", ...legacy }, { kind: "approval", ...child }]);
    expect(blocks[0]).not.toHaveProperty("command");
    expect(blocks[0]).not.toHaveProperty("where");
  });

  it("shows breadcrumbs up the parent chain, sends a message with a bounded ref, and lists the backlink", async () => {
    await addNode("node-co", "coordinator");
    await addNode("node-br", "ws9-d1-broker", { parent: "node-co", harness: "codex" });
    await db.insertInto("agent_blocks").values({
      id: "b-br-8", owner_id: OWNER, lineage_id: "node-br", parent_block_id: null, kind: "result", position: "a8",
      content: JSON.stringify({ resultKind: "pr", title: "Window leases", body: "x".repeat(3_000), testRun: null, pr: null }), revision: 0, created_at: NOW, archived_at: null,
    } as never).execute();
    const send = vi.fn().mockResolvedValue(undefined);
    const pages = createPagesService({ db, send, decisions: { decide: vi.fn() }, now });
    const page = await pages.page(OWNER, "node-br");
    expect(page.breadcrumbs.map((crumb) => crumb.label)).toEqual(["coordinator", "ws9-d1-broker"]);
    expect(page.blocks[0]).toMatchObject({ kind: "result", title: "Window leases" });
    expect((await pages.search(OWNER, "leases"))[0]).toMatchObject({ kind: "result", resultKind: "pr", detail: "pull request", lineageId: "node-br", blockId: "b-br-8" });
    await db.insertInto("agent_blocks").values({
      id: "b-ci", owner_id: OWNER, lineage_id: "node-br", parent_block_id: null, kind: "result", position: "a11",
      content: JSON.stringify({ title: "CI checks", resultKind: "test_run" }), revision: 0, created_at: NOW, archived_at: null,
    }).execute();
    expect((await pages.search(OWNER, "CI checks"))[0]).toMatchObject({ resultKind: "test_run", detail: "test run" });
    // Older rows can still be mentioned even when their result subtype is missing or unrecognized.
    for (const [i, content] of [{ title: "Legacy result" }, { title: "Legacy result", resultKind: "other" }].entries()) {
      await db.insertInto("agent_blocks").values({
        id: `b-legacy-${i}`, owner_id: OWNER, lineage_id: "node-br", parent_block_id: null, kind: "result", position: `a${9 + i}`,
        content: JSON.stringify(content), revision: 0, created_at: NOW, archived_at: null,
      }).execute();
    }
    const legacy = await pages.search(OWNER, "Legacy result");
    expect(legacy).toHaveLength(2);
    for (const target of legacy) {
      expect(target).toMatchObject({ kind: "result", detail: "result" });
      expect(target).not.toHaveProperty("resultKind");
    }
    const request = { lineageId: "node-co", text: "Compare @ws9-d1-broker/result", refs: [{ lineageId: "node-br", blockId: "b-br-8" }], clientRequestId: randomUUID() };
    await pages.send(OWNER, request);
    await pages.send(OWNER, request);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![2]).toContain("[ref node-br/b-br-8]");
    expect(Buffer.byteLength(send.mock.calls[0]![2] as string)).toBeLessThanOrEqual(16_384);
    expect((await pages.backlinks(OWNER, "node-br"))[0]).toMatchObject({ kind: "mention", from: { label: "coordinator" } });
    // Fault: a mention that reaches a block outside the owner's agents.
    await expect(pages.send(OWNER, { ...request, refs: [{ lineageId: "node-br", blockId: "b-nope" }], clientRequestId: randomUUID() })).rejects.toMatchObject({ code: "not_found" });
  });

  it("lists pending permission prompts with their kind and refuses a session-wide yes for a hard deny", async () => {
    await addNode("node-ws4", "ws4-agents");
    const id = await addApproval("node-ws4", "git push origin main");
    const decide = vi.fn().mockResolvedValue({});
    const pages = createPagesService({ db, send: vi.fn(), decisions: { decide }, now });
    const activity = await pages.activity(OWNER, { count: 0, uses: 0 });
    expect(activity.approvals[0]).toMatchObject({ approvalId: id, commandKind: null, hardDeny: "git_push_protected", detail: "hard deny · approve once only" });
    await expect(pages.decide(OWNER, id, "allow_session")).rejects.toMatchObject({ code: "invalid_request" });
    await pages.decide(OWNER, id, "allow_once");
    expect(decide).toHaveBeenCalledWith(expect.objectContaining({ approvalId: id, decision: "allow_once", actor: { kind: "human", via: "studio" } }));
  });
});

describe("fleet", () => {
  it("reads this computer's load from the OS with the MC-6.1 thresholds", async () => {
    const [busy] = await localFleetSource("primary", () => ({ load: 3, cores: 4, free: 4, total: 16 })).computers(OWNER);
    expect(busy).toMatchObject({ cpuPct: 75, ramPct: 75, state: "busy" });
    const [saturated] = await localFleetSource("studio-dev", () => ({ load: 1, cores: 4, free: 1, total: 16 }), "build").computers(OWNER);
    expect(saturated).toMatchObject({ computerId: "studio-dev", name: "This computer", state: "saturated" });
  });
});
