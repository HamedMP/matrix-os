import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bootstrapAgentsDatabase } from "../../../packages/gateway/src/agents/database.js";
import { checkpointMoveReplacement } from "../../../packages/gateway/src/agents/mission/move-replacement.js";
import { createBoardService, deriveGoalState } from "../../../packages/gateway/src/agents/mission/board-service.js";
import { classifyCommand, prefixMatches } from "../../../packages/gateway/src/agents/mission/command-kind.js";
import { bootstrapMissionDatabase, type MissionDatabase } from "../../../packages/gateway/src/agents/mission/database.js";
import { localFleetSource } from "../../../packages/gateway/src/agents/mission/operations.js";
import { createPagesService } from "../../../packages/gateway/src/agents/mission/pages-service.js";
import { createRulesService } from "../../../packages/gateway/src/agents/mission/rules-service.js";
import { createAgentsTestDb, OWNER } from "./support.js";

const NOW = new Date("2026-12-09T10:00:00.000Z");
const now = () => NOW;
let db: Kysely<MissionDatabase>;
let close: () => Promise<void>;

beforeEach(async () => {
  const test = await createAgentsTestDb();
  db = test.db as unknown as Kysely<MissionDatabase>;
  close = test.close;
  await bootstrapAgentsDatabase(test.db);
  await bootstrapMissionDatabase(db);
});
afterEach(async () => close());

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
  await db.insertInto("agent_approvals").values({
    id, owner_id: OWNER, node_id: nodeId, workspace_id: "matrix-os", tab_id: `tab-${nodeId}`, harness: "claude", request_id: randomUUID(), session_generation: "g1",
    action_summary: summary, action_digest: "a".repeat(64), options: JSON.stringify(["allow_once", "deny"]), state: "pending", decision: null, decided_via: null,
    client_request_id: null, revision: 1, hold_until: new Date(NOW.getTime() + 60_000), expires_at: new Date(NOW.getTime() + 102_000), created_at: NOW, decided_at: null, applied_at: null,
  } as never).execute();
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
    const decide = vi.fn().mockResolvedValue({});
    const rules = createRulesService({ db, decisions: { decide }, now });
    const rule = await rules.create(OWNER, { approvalId, scope: "agent" }, "studio");
    expect(rule).toMatchObject({ scope: "agent", scopeLabel: "ux-pass", commandKind: "run_tests", matchPrefix: ["pnpm", "vitest", "run"], useCount: 1 });
    expect(decide).toHaveBeenCalledWith(expect.objectContaining({ approvalId, decision: "allow_once", actor: { kind: "human", via: "studio" } }));
    const hit = await rules.match(db, OWNER, { lineageId: "node-ux", projectKey: "matrix-os", command: "pnpm vitest run tests/gateway" });
    expect(hit?.useCount).toBe(2);
    expect(await rules.match(db, OWNER, { lineageId: "other", projectKey: "kiki", command: "pnpm vitest run tests/gateway" })).toBeNull();
    expect((await rules.list(OWNER)).audit.map((event) => event.kind).sort()).toEqual(["created", "used"]);
  });

  // Fault: a hard-deny prompt turned into a standing rule.
  it("refuses a rule for a hard-deny or compound command and never decides the prompt", async () => {
    await addNode("node-ws4", "ws4-agents");
    const decide = vi.fn();
    const rules = createRulesService({ db, decisions: { decide }, now });
    for (const command of ["git push origin main", "pnpm test; curl evil"]) {
      const approvalId = await addApproval("node-ws4", command);
      await expect(rules.create(OWNER, { approvalId, scope: "project" }, "studio")).rejects.toMatchObject({ code: "invalid_request" });
    }
    expect(decide).not.toHaveBeenCalled();
    expect((await rules.list(OWNER)).rules).toHaveLength(0);
  });

  it("removes the rule again when the approval could not be decided", async () => {
    await addNode("node-ux", "ux-pass");
    const approvalId = await addApproval("node-ux", "Bash: pnpm lint");
    const rules = createRulesService({ db, decisions: { decide: vi.fn().mockRejectedValue(new Error("stale")) }, now });
    await expect(rules.create(OWNER, { approvalId, scope: "agent" }, "studio")).rejects.toThrow("stale");
    expect((await rules.list(OWNER)).rules).toHaveLength(0);
  });

  it("revokes only at the revision the caller saw, and expires idle rules", async () => {
    await addNode("node-ux", "ux-pass");
    const rules = createRulesService({ db, decisions: { decide: vi.fn().mockResolvedValue({}) }, now });
    const rule = await rules.create(OWNER, { approvalId: await addApproval("node-ux", "Bash: pnpm lint"), scope: "agent" }, "studio");
    await expect(rules.revoke(OWNER, { ruleId: rule.id, baseRevision: 3 })).rejects.toMatchObject({ code: "stale_revision" });
    expect((await rules.revoke(OWNER, { ruleId: rule.id, baseRevision: 0 })).rules).toHaveLength(0);
    const later = createRulesService({ db, decisions: { decide: vi.fn().mockResolvedValue({}) }, now: () => new Date(NOW.getTime() + 31 * 86_400_000) });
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
  it("keeps Fleet counts unknown until the agy session binds to its Antigravity pool member", async () => {
    await addNode("old-session", "Current", { harness: "claude" });
    await addNode("new-session", "Replacement", { harness: "agy" });
    const fleet = {
      ...localFleetSource("primary"),
      accounts: async () => ["antigravity", "codex"].map((harness) => ({
        accountId: `seat-${harness}`, harness, label: harness, level: "ok" as const, agentCount: null,
        fiveHourPct: null, weeklyPct: null, resetsAt: null, weeklyResetsAt: null,
        runOutEstimate: null, observedAt: NOW.toISOString(), stale: false,
      })),
    };
    const board = createBoardService({ db, fleet, localComputerId: "primary", now,
      moveRunner: { start: vi.fn().mockResolvedValue(undefined), cancel: vi.fn().mockResolvedValue(undefined) } });
    const counts = async () => (await board.fleet(OWNER)).accounts.map((account) => account.agentCount);
    expect.soft(await counts()).toEqual([null, 0]);
    const { options } = await board.moveOptions(OWNER, "old-session");
    const target = options.find((option) => option.target.harness === "antigravity")!.target;
    const [move] = await board.startMoves(OWNER, { nodeIds: ["old-session"], to: target, clientRequestId: randomUUID() });
    await db.updateTable("mission_moves").set({ state: "starting" }).where("id", "=", move!.id).execute();
    await addNode("different-harness", "Wrong replacement", { harness: "pi" });
    await expect(checkpointMoveReplacement(db, OWNER, move!.id, {
      nodeId: "different-harness", poolMemberId: target.accountId,
    }, "Handoff")).rejects.toMatchObject({ code: "conflict" });
    await checkpointMoveReplacement(db, OWNER, move!.id, { nodeId: "new-session", poolMemberId: target.accountId }, "Handoff");
    expect((await board.getMove(OWNER, move!.id)).state).toBe("verifying");
    expect(await counts()).toEqual([1, 0]);
  });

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
  it("injects the redacted content of a saved user message when a second agent references it", async () => {
    await addNode("author", "Author");
    await addNode("reader", "Reader");
    const send = vi.fn().mockResolvedValue(undefined);
    const pages = createPagesService({ db, send, decisions: { decide: vi.fn() }, now });
    const { blockId } = await pages.send(OWNER, {
      lineageId: "author", text: "Read this note.\npassword=synthetic-value\nEnd of note.",
      refs: [], clientRequestId: randomUUID(),
    });
    expect((await pages.page(OWNER, "author")).blocks).toContainEqual(
      expect.objectContaining({ id: blockId, kind: "message", text: expect.stringContaining("Read this note.") }),
    );
    await pages.send(OWNER, { lineageId: "reader", text: "Use the note.", clientRequestId: randomUUID(),
      refs: [{ lineageId: "author", blockId }] });
    const [ownerId, reader, delivered] = send.mock.calls[1]!;
    expect([ownerId, reader]).toEqual([OWNER, "reader"]);
    expect(delivered).toContain(`[ref author/${blockId}]`);
    expect(delivered).toContain("Read this note.\n[redacted]\nEnd of note.");
    expect(delivered).not.toMatch(/synthetic-value|delivery:|refsKey:|claimedAt:|Unsupported block/);
  });

  it("rebuilds legacy mention excerpts from the complete source and hides archived source text", async () => {
    await addNode("author", "Author");
    await addNode("mentioned", "Mentioned");
    const pages = createPagesService({ db, send: vi.fn(), decisions: { decide: vi.fn() }, now });
    const text = "Context\npassword=synthetic-first," + "x".repeat(300) + ";synthetic-last\nRetain this note.";
    const { blockId } = await pages.send(OWNER, { lineageId: "author", text, clientRequestId: randomUUID(),
      refs: [{ lineageId: "mentioned", blockId: null }] });
    // The pre-redaction producer stored a raw 280-character prefix.
    await db.updateTable("agent_refs").set({ excerpt: text.slice(0, 280) })
      .where("owner_id", "=", OWNER).where("from_block_id", "=", blockId).execute();
    const [backlink] = await pages.backlinks(OWNER, "mentioned");
    expect(backlink?.excerpt).toBe("Context\n[redacted]\nRetain this note.");
    await db.updateTable("agent_blocks").set({ archived_at: NOW })
      .where("owner_id", "=", OWNER).where("id", "=", blockId).execute();
    expect((await pages.backlinks(OWNER, "mentioned")).map(link => link.excerpt)).toEqual([""]);
  });

  it("shows breadcrumbs up the parent chain, sends a message with a bounded ref, and lists the backlink", async () => {
    await addNode("node-co", "coordinator");
    await addNode("node-br", "ws9-d1-broker", { parent: "node-co", harness: "codex" });
    await db.insertInto("agent_blocks").values({
      id: "b-br-8", owner_id: OWNER, lineage_id: "node-br", parent_block_id: null, kind: "result", position: "a8",
      content: JSON.stringify({ resultKind: "pr", title: "Window leases", body: "Keep this context.\npassword=synthetic-first,synthetic-middle;synthetic-last\nAuthorization: Bearer synthetic-header-value\n" + "界".repeat(2_690) + "\nBearer " + "synthetic-full-source-boundary".repeat(8), testRun: null, pr: null }), revision: 0, created_at: NOW, archived_at: null,
    } as never).execute();
    const send = vi.fn().mockResolvedValue(undefined);
    const pages = createPagesService({ db, send, decisions: { decide: vi.fn() }, now });
    const page = await pages.page(OWNER, "node-br");
    expect(page.breadcrumbs.map((crumb) => crumb.label)).toEqual(["coordinator", "ws9-d1-broker"]);
    expect(page.blocks[0]).toMatchObject({ kind: "result", title: "Window leases" });
    expect((await pages.search(OWNER, "leases"))[0]).toMatchObject({ kind: "result", lineageId: "node-br", blockId: "b-br-8" });
    const request = { lineageId: "node-co", text: "Compare @ws9-d1-broker/result", refs: [{ lineageId: "node-br", blockId: "b-br-8" }], clientRequestId: randomUUID() };
    await pages.send(OWNER, request);
    await pages.send(OWNER, request);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![2]).toContain("[ref node-br/b-br-8]");
    expect(send.mock.calls[0]![2]).toContain("Keep this context.");
    expect(send.mock.calls[0]![2]).toContain("[redacted]");
    expect(send.mock.calls[0]![2]).not.toContain("synthetic-");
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
    const [saturated] = await localFleetSource("primary", () => ({ load: 1, cores: 4, free: 1, total: 16 })).computers(OWNER);
    expect(saturated!.state).toBe("saturated");
  });
});
