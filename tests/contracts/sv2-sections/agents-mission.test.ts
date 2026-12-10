import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  AgentBlockSchema, AgentPageSchema, BoardGoalCreateRequestSchema, CapacityOverviewSchema, FleetSnapshotSchema, GoalCreateRequestSchema, GoalDetailSchema, GoalsListResponseSchema,
  HARD_DENY_KINDS, MentionTargetSchema, MoveRequestSchema, MoveSchema, PermissionRulesResponseSchema, ResultKindSchema,
} from "@matrix-os/contracts/agents-mission";

const at = "2026-12-09T10:00:00.000Z";
const goal = {
  id: "g1", title: "WS-9 Desktop, files, browser", subtitle: "4 agents · Stack D", state: "stalled", specPath: "specs/2787/spec.md", specState: "ok", specChangedAt: at,
  layersDone: 2, layersPlanned: 5, prLine: "#4201 stack · 3/5", ci: "pass", findingsLine: "1 P1 · 2 P2", qa: "not_reported",
  lastActivity: "Stalled 42m · ws9-d2 no progress", needsYouCount: 0, agentCount: 4,
  stamp: { source: "github", observedAt: at, stale: false }, revision: 1,
};
const program = { id: "p1", name: "Studio v2 launch", goalCount: 1, agentCount: 4, computerCount: 2, counts: { on_track: 0, stalled: 1, needs_you: 0, failed: 0, done: 0 }, githubConnected: true };

describe("agents-mission contracts", () => {
  it("accepts bounded approval commands and location independently on existing page blocks", () => {
    const approval = { id: "b-approval", position: "a1", revision: 1, createdAt: at,
      kind: "approval", approvalId: "a1", title: "Install dependencies", state: "pending" };
    const where = { project: "matrix-os", computerName: "Main computer" };
    for (const fields of [{}, { command: "pnpm install --frozen-lockfile" }, { where }, { command: "a".repeat(2000), where }]) {
      expect(AgentBlockSchema.parse({ ...approval, ...fields })).toEqual({ ...approval, ...fields });
    }
    for (const fields of [{ command: "a".repeat(2001) }, { where: { project: "matrix-os" } }, { where: { ...where, computerName: "" } }]) {
      expect(AgentBlockSchema.safeParse({ ...approval, ...fields }).success).toBe(false);
    }
  });

  it("accepts each result block kind on a mention and preserves legacy targets", () => {
    const target = { kind: "result", lineageId: "agent-1", blockId: "b-r", label: "Result", detail: "", archived: false };
    expect(MentionTargetSchema.parse(target)).toEqual(target);
    for (const resultKind of ResultKindSchema.options) {
      expect(MentionTargetSchema.parse({ ...target, resultKind })).toEqual({ ...target, resultKind });
    }
    expect(MentionTargetSchema.safeParse({ ...target, resultKind: "other" }).success).toBe(false);
    expect(MentionTargetSchema.safeParse({ ...target, kind: "agent", resultKind: "pr" }).success).toBe(false);
  });

  it("loads the public goal operation and its schema in a plain Node process", async () => {
    const cwd = fileURLToPath(new URL("../../../packages/contracts/", import.meta.url));
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "--eval", `
      import { OPERATIONS } from "#public-api/domains/agents-mission";
      import { BoardGoalCreateRequestSchema } from "@matrix-os/contracts/agents-mission";
      console.log(OPERATIONS["agents.goals.create"].input === BoardGoalCreateRequestSchema);
    `], { cwd, env: { PATH: process.env.PATH ?? "" }, timeout: 10_000 });
    expect(stdout.trim()).toBe("true");
  });
  it("parses a Board page and refuses a CI value the board cannot show", () => {
    expect(GoalsListResponseSchema.parse({ programs: [program], program, goals: [goal], nextCursor: null }).goals).toHaveLength(1);
    // Fault: a stale CI result rendered as passing; only the four known values are allowed.
    expect(GoalsListResponseSchema.safeParse({ programs: [], program: null, goals: [{ ...goal, ci: "green" }], nextCursor: null }).success).toBe(false);
  });

  it("caps layers at 20 and validates the repo slug on create", () => {
    const sources = { layers: goal.stamp, findings: "Greptile", qa: null, agentsAt: null };
    expect(GoalDetailSchema.safeParse({ goal, context: "Studio v2", stall: null, layers: [], findings: [], qa: [], children: [], sources, archive: null }).success).toBe(true);
    expect(GoalCreateRequestSchema.safeParse({ programId: "p1", title: "x", computerId: "c", repo: "owner/repo" }).success).toBe(true);
    expect(GoalCreateRequestSchema.safeParse({ programId: "p1", title: "x", computerId: "c", repo: "../etc" }).success).toBe(false);
    expect(GoalCreateRequestSchema.safeParse({ programId: "p1", title: "x", computerId: "c", plannedLayers: 21 }).success).toBe(false);
  });

  it("requires a scoped spec link, unique targets and a bounded mix for a Board goal", () => {
    const request = { programId: "release", title: "Verify release", computerIds: ["primary", "build"],
      agentMix: [{ harness: "agy", count: 2 }], clientRequestId: "8a34cb31-6479-4ded-a672-bca60091581c",
      needsYouRouting: "inbox_phone", stopAt: { budgetMinor: 2500, maxHours: 4 } };
    expect(BoardGoalCreateRequestSchema.safeParse(request).success).toBe(true);
    for (const change of [{ specPath: "specs/x.md" }, { specComputerId: "build" }, { specPath: "../x", specComputerId: "build" },
      { computerIds: ["build", "build"] }, { agentMix: [{ harness: "agy", count: 2 }, { harness: "agy", count: 2 }] },
      { agentMix: ["codex", "pi", "claude"].map(harness => ({ harness, count: 6 })) }]) {
      expect(BoardGoalCreateRequestSchema.safeParse({ ...request, ...change }).success).toBe(false);
    }
  });

  it("bounds bulk moves to 10 agents and needs an idempotency key", () => {
    const body = { nodeIds: ["n1"], to: { harness: "codex", accountId: "a1" }, clientRequestId: "6f1c3b9e-2b7a-4c1e-9d55-1b2a3c4d5e6f" };
    expect(MoveRequestSchema.parse(body).setPoolPolicyHandOff).toBe(false);
    expect(MoveRequestSchema.safeParse({ ...body, nodeIds: Array.from({ length: 11 }, (_, i) => `n${i}`) }).success).toBe(false);
    expect(MoveRequestSchema.safeParse({ ...body, clientRequestId: undefined }).success).toBe(false);
    const move = { id: "m1", nodeId: "n1", newNodeId: null, from: body.to, to: body.to, initiator: "owner", agentLabel: "n1", fromLabel: "Claude", toLabel: "Codex", toComputerName: "Main", summaryBytes: null, approvalsReset: 0, state: "stopping_old", error: null, revision: 0, createdAt: at, finishedAt: null };
    expect(MoveSchema.safeParse(move).success).toBe(true);
  });

  // Fault: a hard-deny kind stored as a standing rule, so merges or deploys run unattended.
  it("keeps hard-deny kinds out of standing rules", () => {
    const rule = { id: "r1", scope: "agent", scopeLabel: "ux-pass", originLabel: "ux-pass", commandKind: "run_tests", matchPrefix: ["pnpm", "test"], createdVia: "studio", useCount: 7, lastUsedAt: at, createdAt: at, expiresAt: at, revision: 0 };
    expect(PermissionRulesResponseSchema.safeParse({ rules: [rule], hardDeny: [...HARD_DENY_KINDS], audit: [] }).success).toBe(true);
    expect(PermissionRulesResponseSchema.safeParse({ rules: [{ ...rule, commandKind: "git_merge_pr" }], hardDeny: [], audit: [] }).success).toBe(false);
  });

  it("parses fleet, capacity and every block kind of an agent page", () => {
    const computer = { computerId: "c", name: "Main", state: "offline", cpuPct: null, ramPct: null, lastSeenAt: null, queuedCount: 0, saturatedSince: null };
    const fleet = { computers: [computer], accounts: [], creditMinor: null, creditLimitMinor: null, agents: [], limits: [], warning: false, observedAt: at };
    expect(FleetSnapshotSchema.safeParse(fleet).success).toBe(true);
    for (const accountsSource of ["ok", "unavailable"])
      expect(FleetSnapshotSchema.parse({ ...fleet, accountsSource }).accountsSource).toBe(accountsSource);
    expect(FleetSnapshotSchema.safeParse({ ...fleet, accountsSource: "unknown" }).success).toBe(false);
    // Fault: an unknown load reported as 0 instead of null.
    expect(FleetSnapshotSchema.safeParse({ ...fleet, computers: [{ ...computer, cpuPct: undefined }] }).success).toBe(false);
    expect(CapacityOverviewSchema.safeParse({ reclaim: [], jobComputers: [{ id: "j1", goalId: "g1", label: "job · ws9-race", state: "archive_failed", archiveExpiresAt: null }], pausedComputerIds: [], plan: null }).success).toBe(true);
    const base = { id: "b-1", position: "a0", revision: 0, createdAt: at };
    const ref = { lineageId: "l1", label: "ux-pass", harness: "codex" };
    const blocks = [
      { ...base, kind: "message", author: "envelope", from: ref, relation: "child", headline: "finished", text: "◆ From ux-pass" },
      { ...base, kind: "tool_call", name: "bash", verb: "Ran", summary: "pnpm test", meta: null, state: "done" },
      { ...base, kind: "terminal_snapshot", lines: ["ok"] },
      { ...base, kind: "child_agent", child: ref, state: "finished_unread", computerName: null, summary: null },
      { ...base, kind: "result", resultKind: "pr", title: "#4201", body: "", testRun: null, pr: { number: 4201, head: "h", base: "main", reviewScore: 5, ci: "pass", additions: 1, deletions: 0, files: 1 } },
      { ...base, kind: "approval", approvalId: "a1", title: "Run tests", state: "pending" },
      { ...base, kind: "note", text: "n" },
      { ...base, kind: "embed", target: ref, blockId: null, status: "stale", snapshot: "", lastSeenAt: at },
      { ...base, kind: "marker", text: "Unsupported block" },
    ];
    for (const block of blocks) expect(AgentBlockSchema.safeParse(block).success, block.kind).toBe(true);
    expect(AgentBlockSchema.safeParse({ ...base, kind: "video" }).success).toBe(false);
    const page = { agent: ref, computerName: null, location: null, parent: null, breadcrumbs: [], nextCursor: null, catchingUp: false };
    expect(AgentPageSchema.safeParse({ ...page, blocks }).success).toBe(true);
    expect(AgentPageSchema.safeParse({ ...page, blocks: Array.from({ length: 201 }, () => blocks[6]) }).success).toBe(false);
  });
});
