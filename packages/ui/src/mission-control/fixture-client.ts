import type { AgentsMissionClient } from "@matrix-os/client";
import { BoardProgramCreateRequestSchema, type BoardProgram, BoardGoalCreateRequestSchema, BoardGoalPlanSchema, plannedGoalSubtitle, COMMAND_KIND_LABEL, type GoalDetail, type GoalSummary, type HeavyQueueItem, type Move, type PermissionRule, type ReclaimProposal } from "@matrix-os/contracts/agents-mission";
import { fixtureCall, minutesAgo, type FixtureOptions } from "../studio-section/fixture.js";
import {
  FIXTURE_HARD_DENY, fixtureActivity, fixtureCapacity, fixtureFleet, fixtureGoalDetail, fixtureGoals, fixtureHeavyQueue, fixtureMoveOptions, fixtureMoves,
  fixtureProgram, fixtureQuote, fixtureRules, type MissionStory,
} from "./fixture-data.js";
import { fixtureBacklinks, fixtureMentions, fixturePage } from "./fixture-pages.js";

export type { MissionStory } from "./fixture-data.js";

export interface MissionFixtureOptions extends FixtureOptions {
  /** Which Figma state the populated fixture shows (85.1 board, 85.10 saturated, 85.19 placement, 85.20 pressure, 85.22 archive, 85.13 stale). */
  story?: MissionStory;
}

/** The heavy-queue slot limit the fixture enforces, like the gateway's per-computer limit. */
export const FIXTURE_SLOT_LIMIT = 1;

/**
 * In-memory `AgentsMissionClient` (flag `agents_mission_control`) for tests and the fixture-backed demo.
 * Writes are revision-checked like the gateway's single writer.
 */
export function createMissionFixtureClient(options: MissionFixtureOptions = {}): AgentsMissionClient {
  const now = options.now ?? (() => new Date());
  const story = options.story ?? "board";
  const empty = options.scenario === "empty" || story === "first-goal";
  const call = <T>(value: () => T, signal?: AbortSignal) => fixtureCall(options, value, signal);
  const goals: GoalSummary[] = empty ? [] : fixtureGoals(now, story);
  const createdGoals = new Map<string, NonNullable<GoalDetail["plan"]>>();
  const namedPrograms = new Map<string, BoardProgram>();
  const seededProgramId = fixtureProgram([], story).id;
  const defaultProgramId = "fixture-my-goals";
  const programIdOf = (goal: GoalSummary) => createdGoals.get(goal.id)?.programId ?? seededProgramId;
  const fleet = () => {
    const snapshot = fixtureFleet(now, story);
    if (!empty) return snapshot;
    return { accountsSource: snapshot.accountsSource, computers: story === "first-goal" ? snapshot.computers.slice(0, 1) : [], accounts: [], creditMinor: null,
      creditLimitMinor: null, agents: [], limits: [], warning: false, observedAt: now().toISOString() };
  };
  let rules: PermissionRule[] = empty ? [] : fixtureRules(now);
  const moves = new Map<string, Move>(empty ? [] : fixtureMoves(now).map((move) => [move.id, move]));
  const queue = new Map<string, HeavyQueueItem>(empty || (story !== "saturated" && story !== "placement") ? [] : fixtureHeavyQueue(now).map((item) => [item.id, item]));
  const capacity = empty ? { reclaim: [], jobComputers: [], pausedComputerIds: [], plan: null } : fixtureCapacity(story);
  const decided = new Set<string>();
  const rulesResponse = () => ({ rules, hardDeny: FIXTURE_HARD_DENY, audit: rules.map((rule) => ({ id: `ev-${rule.id}`, ruleId: rule.id, kind: "created" as const, commandKind: rule.commandKind, at: rule.createdAt })) });
  const findReclaim = (id: string): ReclaimProposal => {
    const proposal = capacity.reclaim.find((entry) => entry.id === id);
    if (!proposal) throw new Error("not_found");
    return proposal;
  };

  return {
    programs: {
      create: (input, c) => call(() => {
        const { clientRequestId, name, specPath } = BoardProgramCreateRequestSchema.parse(input);
        const prior = namedPrograms.get(clientRequestId);
        if (prior) {
          if (prior.name !== name || prior.specPath !== (specPath ?? null)) throw new Error("conflict");
          return prior;
        }
        if (namedPrograms.size >= 50) throw new Error("rate_limited");
        const specComputerId = specPath ? fleet().computers[0]?.computerId ?? null : null;
        if (specPath && !specComputerId) throw new Error("unavailable");
        const program = { id: clientRequestId, name, specPath: specPath ?? null, specComputerId };
        namedPrograms.set(clientRequestId, program);
        return program;
      }, c?.signal),
    },
    goals: {
      create: (input, c) => call(() => {
        const request = BoardGoalCreateRequestSchema.parse(input);
        const program = request.programId ? namedPrograms.get(request.programId) : undefined;
        const spec = !request.specPath && program?.specPath ? { specPath: program.specPath, specComputerId: program.specComputerId } : {};
        const plan = BoardGoalPlanSchema.parse({ ...request, ...spec, programId: request.programId ?? defaultProgramId });
        const prior = goals.find(goal => goal.id === plan.clientRequestId);
        if (prior) {
          if (JSON.stringify(createdGoals.get(prior.id)) !== JSON.stringify(plan)) throw new Error("conflict");
          return prior;
        }
        if (goals.length >= 100) throw new Error("rate_limited");
        const targets = fleet().computers;
        const computers = targets.map(computer => computer.computerId);
        if ((request.programId && !program && !goals.some(goal => programIdOf(goal) === request.programId)) || plan.computerIds.some(id => !computers.includes(id))
          || (plan.specComputerId && !computers.includes(plan.specComputerId))) throw new Error("not_found");
        const goal: GoalSummary = {
          id: plan.clientRequestId, title: plan.title, subtitle: plannedGoalSubtitle(plan, targets), state: "on_track", specPath: plan.specPath ?? null,
          specState: "missing", specChangedAt: null, layersDone: 0, layersPlanned: plan.plannedLayers, prLine: null, ci: "unknown",
          findingsLine: null, qa: "not_reported", lastActivity: "Goal created", needsYouCount: 0, agentCount: 0,
          stamp: { source: "owner", observedAt: now().toISOString(), stale: false }, revision: 0,
        };
        createdGoals.set(goal.id, plan);
        goals.unshift(goal);
        return goal;
      }, c?.signal),
      list: (input = {}, c) => call(() => {
        const programs = [defaultProgramId, seededProgramId, ...namedPrograms.keys()].flatMap(id => {
          const members = goals.filter(goal => programIdOf(goal) === id);
          if (!members.length && !namedPrograms.has(id)) return [];
          const summary = fixtureProgram(members, story);
          if (id === seededProgramId) return [summary];
          const computers = new Set(members.flatMap(goal => createdGoals.get(goal.id)!.computerIds));
          return [{ ...summary, id, name: namedPrograms.get(id)?.name ?? "My goals", agentCount: 0, computerCount: computers.size, githubConnected: false }];
        });
        const program = input.programId ? programs.find(item => item.id === input.programId) ?? null : programs[0] ?? null;
        return { programs, program, goals: goals.filter(goal => programIdOf(goal) === program?.id), nextCursor: null };
      }, c?.signal),
      get: ({ goalId }, c) => call(() => {
        const goal = goals.find((entry) => entry.id === goalId);
        if (!goal) throw new Error("not_found");
        const plan = createdGoals.get(goal.id);
        if (plan) return { goal, plan, context: namedPrograms.get(plan.programId)?.name ?? (plan.programId === defaultProgramId ? "My goals" : fixtureProgram(goals, story).name), stall: null, layers: [], findings: [], qa: [],
          children: [], sources: { layers: goal.stamp, findings: "review", qa: null, agentsAt: null }, archive: null };
        return fixtureGoalDetail(goal, now, story);
      }, c?.signal),
    },
    fleet: {
      get: (c) => call(fleet, c?.signal),
    },
    moves: {
      list: (c) => call(() => [...moves.values()], c?.signal),
      options: ({ nodeId }, c) => call(() => fixtureMoveOptions(nodeId), c?.signal),
      start: (input, c) => call(() => input.nodeIds.map((nodeId, index) => {
        const move: Move = {
          id: `move-${moves.size + index + 1}`, nodeId, newNodeId: null, from: { harness: "claude", accountId: "acct-claude-max" }, to: input.to, initiator: "owner",
          agentLabel: nodeId, fromLabel: "Claude", toLabel: input.to.harness, toComputerName: "Main computer", summaryBytes: null, approvalsReset: 0,
          state: "requested", error: null, revision: 0, createdAt: now().toISOString(), finishedAt: null,
        };
        moves.set(move.id, move);
        return move;
      }), c?.signal),
      get: ({ moveId }, c) => call(() => {
        const move = moves.get(moveId);
        if (!move) throw new Error("not_found");
        return move;
      }, c?.signal),
      cancel: ({ moveId, baseRevision }, c) => call(() => {
        const move = moves.get(moveId);
        if (!move) throw new Error("not_found");
        if (move.revision !== baseRevision) throw new Error("conflict");
        // MC-4.7: cancel works until stopping_old starts.
        if (["stopping_old", "done", "failed", "cancelled"].includes(move.state)) throw new Error("conflict");
        const next: Move = { ...move, state: "cancelled", revision: move.revision + 1, finishedAt: now().toISOString() };
        moves.set(moveId, next);
        return next;
      }, c?.signal),
    },
    permissionRules: {
      list: (c) => call(rulesResponse, c?.signal),
      create: (input, c) => call(() => {
        const approval = fixtureActivity(now, rules).approvals.find((entry) => entry.approvalId === input.approvalId);
        if (!approval) throw new Error("not_found");
        if (!approval.commandKind || approval.hardDeny) throw new Error("not_ruleable");
        const rule: PermissionRule = {
          id: `rule-${rules.length + 1}`, scope: input.scope, scopeLabel: input.scope === "agent" ? approval.agentLabel : approval.projectLabel, originLabel: approval.agentLabel,
          commandKind: approval.commandKind, matchPrefix: input.matchPrefix ?? approval.suggestedPrefix, createdVia: "studio", useCount: 1, lastUsedAt: now().toISOString(),
          createdAt: now().toISOString(), expiresAt: minutesAgo(now, -30 * 1_440), revision: 0,
        };
        rules = [...rules, rule];
        decided.add(input.approvalId);
        return rule;
      }, c?.signal),
      revoke: ({ ruleId, baseRevision }, c) => call(() => {
        const rule = rules.find((entry) => entry.id === ruleId);
        if (!rule) throw new Error("not_found");
        if (rule.revision !== baseRevision) throw new Error("conflict");
        rules = rules.filter((entry) => entry.id !== ruleId);
        return rulesResponse();
      }, c?.signal),
    },
    activity: {
      get: (c) => call(() => {
        if (empty) return { suggestion: null, approvals: [], today: [], ruleCount: 0, ruleUses: 0, needsYou: [] };
        const activity = fixtureActivity(now, rules);
        return { ...activity, suggestion: activity.suggestion && !decided.has(activity.suggestion.approvalId) ? activity.suggestion : null, approvals: activity.approvals.filter((entry) => !decided.has(entry.approvalId)) };
      }, c?.signal),
      decide: ({ approvalId }, c) => call(() => {
        decided.add(approvalId);
        return { decided: true as const };
      }, c?.signal),
    },
    heavyQueue: {
      list: ({ computerId }, c) => call(() => [...queue.values()].filter((item) => item.state === "queued" && (!computerId || item.computerId === computerId)), c?.signal),
      startAnyway: ({ id }, c) => call(() => {
        const item = queue.get(id);
        if (!item) throw new Error("not_found");
        const running = [...queue.values()].filter((entry) => entry.computerId === item.computerId && entry.state === "started_anyway").length;
        if (running >= FIXTURE_SLOT_LIMIT) throw new Error("slot_limit");
        const next: HeavyQueueItem = { ...item, state: "started_anyway" };
        queue.set(id, next);
        return next;
      }, c?.signal),
      runElsewhere: ({ id }, c) => call(() => {
        const item = queue.get(id);
        if (!item) throw new Error("not_found");
        if (item.kind !== "spawn" || !item.runOnComputerName) throw new Error("conflict");
        const next: HeavyQueueItem = { ...item, state: "moved" };
        queue.set(id, next);
        return next;
      }, c?.signal),
    },
    pages: {
      get: ({ lineageId }, c) => call(() => fixturePage(lineageId, now), c?.signal),
      send: (input, c) => call(() => ({ sent: true as const, blockId: `b-sent-${input.clientRequestId.slice(0, 8)}` }), c?.signal),
    },
    refs: { search: ({ q }, c) => call(() => (empty ? [] : fixtureMentions(q)), c?.signal) },
    backlinks: { list: ({ lineageId }, c) => call(() => (empty ? [] : fixtureBacklinks(lineageId, now)), c?.signal) },
    capacity: {
      get: (c) => call(() => capacity, c?.signal),
      reclaim: ({ proposalId, itemIds, baseRevision }, c) => call(() => {
        const proposal = findReclaim(proposalId);
        if (proposal.revision !== baseRevision) throw new Error("conflict");
        if (itemIds.some((id) => !proposal.items.some((item) => item.id === id))) throw new Error("not_reclaimable");
        Object.assign(proposal, { state: "done", revision: proposal.revision + 1 });
        return proposal;
      }, c?.signal),
      dismiss: ({ proposalId, baseRevision }, c) => call(() => {
        const proposal = findReclaim(proposalId);
        if (proposal.revision !== baseRevision) throw new Error("conflict");
        Object.assign(proposal, { state: "dismissed", revision: proposal.revision + 1 });
        return proposal;
      }, c?.signal),
      quoteJobComputer: ({ goalId, jobLabel }, c) => call(() => fixtureQuote(now, goalId, jobLabel), c?.signal),
      createJobComputer: ({ quoteId }, c) => call(() => {
        if (quoteId !== "quote-1") throw new Error("not_found");
        return { id: "job-8", goalId: "ws9", label: "job · ws9-race", state: "requested" as const, archiveExpiresAt: null };
      }, c?.signal),
      resumeArchive: ({ jobComputerId }, c) => call(() => {
        if (!capacity.jobComputers.some((job) => job.id === jobComputerId)) throw new Error("not_found");
        return { queued: true as const };
      }, c?.signal),
      keepArchive: ({ jobComputerId }, c) => call(() => {
        const job = capacity.jobComputers.find((entry) => entry.id === jobComputerId);
        if (!job) throw new Error("not_found");
        job.archiveExpiresAt = null;
        return job;
      }, c?.signal),
    },
  };
}

/** "Run tests", never the enum (shared by the Activity card, rules page and mobile rows). */
export function commandKindLabel(kind: PermissionRule["commandKind"]): string {
  return COMMAND_KIND_LABEL[kind];
}
