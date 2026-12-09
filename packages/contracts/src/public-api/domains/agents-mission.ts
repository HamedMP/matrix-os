import { z } from "zod/v4";
import type { AppOsOperation } from "#app-os/operations";
import type { AppOsScopeDefinition } from "#app-os/scopes";
import type { PublicApiBinding } from "#public-api/bindings";
import {
  AgentPageSchema, BacklinkSchema, BoardGoalCreateRequestSchema, CapacityOverviewSchema, FleetSnapshotSchema, GoalDetailSchema, GoalSummarySchema, GoalsListRequestSchema, GoalsListResponseSchema,
  MissionReportSchema, MissionReportReceiptSchema, HeavySlotInputSchema, HeavySlotResultSchema, HeavyQueueItemSchema, JobComputerCreateRequestSchema, JobComputerQuoteSchema, JobComputerSchema, MentionTargetSchema, MissionActivitySchema, MissionId,
  MoveOptionsResponseSchema, MoveRequestSchema, MoveSchema, PageSendRequestSchema, PermissionRuleCreateRequestSchema, PermissionRuleRevokeRequestSchema,
  PermissionRuleSchema, PermissionRulesResponseSchema, ReclaimProposalSchema, ReclaimRequestSchema,
} from "../../agents-orchestration/mission/index.js";

/**
 * Swarm mission control (spec 2782 mission-control.md, block-model.md, capacity-and-job-computers.md; Figma 85) as
 * App OS operations, served by the gateway (`packages/gateway/src/agents/mission/operations.ts`) behind
 * `studio_v2_agents` and `agents_mission_control`. Scopes are WS-4's (`domains/agents.ts`). Anything that starts work
 * on another computer, spends money, deletes files or approves a prompt is `agents.approve`: human-only, never grantable.
 */
export const SCOPES = {} as const satisfies Record<string, AppOsScopeDefinition>;

const empty = z.strictObject({});
const call = { since: 1, kind: "call", target: "gateway", surfaces: "all" } as const;
const Rev = z.number().int().nonnegative();

export const OPERATIONS = {
  "agents.report": { ...call, scope: "agents.write", input: MissionReportSchema, output: MissionReportReceiptSchema },
  "agents.heavy": { ...call, scope: "agents.write", input: HeavySlotInputSchema, output: HeavySlotResultSchema },
  "agents.goals.list": { ...call, scope: "agents.read", input: GoalsListRequestSchema, output: GoalsListResponseSchema },
  "agents.goals.get": { ...call, scope: "agents.read", input: z.strictObject({ goalId: MissionId }), output: GoalDetailSchema },
  "agents.goals.create": { ...call, scope: "agents.write", input: BoardGoalCreateRequestSchema, output: GoalSummarySchema },
  "agents.fleet.get": { ...call, scope: "agents.read", input: empty, output: FleetSnapshotSchema },
  "agents.moves.list": { ...call, scope: "agents.read", input: empty, output: z.strictObject({ moves: z.array(MoveSchema).max(50) }) },
  "agents.moves.options": { ...call, scope: "agents.read", input: z.strictObject({ nodeId: MissionId }), output: MoveOptionsResponseSchema },
  "agents.moves.start": { ...call, scope: "agents.approve", input: MoveRequestSchema, output: z.strictObject({ moves: z.array(MoveSchema).max(10) }) },
  "agents.moves.get": { ...call, scope: "agents.read", input: z.strictObject({ moveId: MissionId }), output: MoveSchema },
  "agents.moves.cancel": { ...call, scope: "agents.write", input: z.strictObject({ moveId: MissionId, baseRevision: Rev }), output: MoveSchema },
  "agents.rules.list": { ...call, scope: "agents.read", input: empty, output: PermissionRulesResponseSchema },
  "agents.rules.create": { ...call, scope: "agents.approve", input: PermissionRuleCreateRequestSchema, output: PermissionRuleSchema },
  "agents.rules.revoke": { ...call, scope: "agents.write", input: PermissionRuleRevokeRequestSchema, output: PermissionRulesResponseSchema },
  "agents.activity.get": { ...call, scope: "agents.read", input: empty, output: MissionActivitySchema },
  "agents.activity.decide": {
    ...call, scope: "agents.approve",
    input: z.strictObject({ approvalId: z.string().uuid(), decision: z.enum(["allow_once", "allow_session", "deny"]) }),
    output: z.strictObject({ decided: z.literal(true) }),
  },
  "agents.heavyQueue.list": { ...call, scope: "agents.read", input: z.strictObject({ computerId: z.string().min(1).max(128).optional() }), output: z.strictObject({ items: z.array(HeavyQueueItemSchema).max(200) }) },
  "agents.heavyQueue.startAnyway": { ...call, scope: "agents.approve", input: z.strictObject({ id: MissionId }), output: HeavyQueueItemSchema },
  "agents.heavyQueue.runElsewhere": { ...call, scope: "agents.approve", input: z.strictObject({ id: MissionId }), output: HeavyQueueItemSchema },
  "agents.pages.get": { ...call, scope: "agents.read", input: z.strictObject({ lineageId: MissionId, cursor: z.string().max(256).optional() }), output: AgentPageSchema },
  "agents.pages.send": { ...call, scope: "agents.write", input: PageSendRequestSchema, output: z.strictObject({ sent: z.literal(true), blockId: z.string().max(80) }) },
  "agents.refs.search": { ...call, scope: "agents.read", input: z.strictObject({ q: z.string().max(80), lineageId: MissionId.optional() }), output: z.strictObject({ targets: z.array(MentionTargetSchema).max(30) }) },
  "agents.backlinks.list": { ...call, scope: "agents.read", input: z.strictObject({ lineageId: MissionId }), output: z.strictObject({ backlinks: z.array(BacklinkSchema).max(100) }) },
  "agents.capacity.get": { ...call, scope: "agents.read", input: empty, output: CapacityOverviewSchema },
  "agents.capacity.reclaim": { ...call, scope: "agents.approve", input: ReclaimRequestSchema, output: ReclaimProposalSchema },
  "agents.capacity.dismiss": { ...call, scope: "agents.write", input: z.strictObject({ proposalId: MissionId, baseRevision: Rev }), output: ReclaimProposalSchema },
  "agents.capacity.quoteJobComputer": { ...call, scope: "agents.write", input: z.strictObject({ goalId: MissionId, jobLabel: z.string().min(1).max(80) }), output: JobComputerQuoteSchema },
  "agents.capacity.createJobComputer": { ...call, scope: "agents.approve", input: JobComputerCreateRequestSchema, output: JobComputerSchema },
  "agents.capacity.resumeArchive": {
    ...call, scope: "agents.approve",
    input: z.strictObject({ jobComputerId: MissionId, computerId: z.string().min(1).max(128), clientRequestId: z.string().uuid() }),
    output: z.strictObject({ queued: z.literal(true) }),
  },
  "agents.capacity.keepArchive": { ...call, scope: "agents.write", input: z.strictObject({ jobComputerId: MissionId }), output: JobComputerSchema },
} as const satisfies Record<string, AppOsOperation & { scope: string }>;

const read = ["app", "view", "token"] as const;
const b = (title: string, grantableTo: readonly ("app" | "view" | "token")[]) => ({ title, stability: "beta", grantableTo, http: true }) as const;
export const BINDINGS = {
  "agents.report": { ...b("Publish a worker result to its goal", ["token"]), cli: { group: "agents", verb: "report", positional: ["nodeId"] }, mcp: { server: "agents", name: "agents_report" } },
  "agents.heavy": { ...b("Acquire, renew or release a heavy capacity slot", ["token"]), cli: { group: "agents", verb: "heavy" }, mcp: { server: "agents", name: "heavy" } },
  "agents.goals.list": { ...b("List the Board's goals", read), cli: { group: "agents", verb: "goals" }, mcp: { server: "agents", name: "agents_goals" } },
  "agents.goals.get": { ...b("Show a goal", read), cli: { group: "agents", verb: "goal", positional: ["goalId"] }, mcp: { server: "agents", name: "agents_goal" } },
  "agents.goals.create": { ...b("Create a goal on the Board", ["token"]), cli: { group: "agents", verb: "plan" }, mcp: { server: "agents", name: "agents_plan" } },
  "agents.fleet.get": b("Show computer health and usage left", read),
  "agents.moves.list": b("List agent moves", read),
  "agents.moves.options": b("List where an agent can move", read),
  "agents.moves.start": { ...b("Move agents to another harness", []), cli: { group: "agents", verb: "move" } },
  "agents.moves.get": b("Show a move", read),
  "agents.moves.cancel": b("Cancel a move", ["token"]),
  "agents.rules.list": b("List standing permission rules", read),
  "agents.rules.create": b("Make a standing permission rule", []),
  "agents.rules.revoke": b("Revoke a standing permission rule", ["token"]),
  "agents.activity.get": b("Show approvals and blocked agents", read),
  "agents.activity.decide": b("Answer a permission prompt", []),
  "agents.heavyQueue.list": b("List heavy jobs waiting for a computer", read),
  "agents.heavyQueue.startAnyway": b("Start a queued heavy job now", []),
  "agents.heavyQueue.runElsewhere": b("Run a queued spawn on another computer", []),
  "agents.pages.get": b("Show an agent's page", read),
  "agents.pages.send": b("Message an agent from its page", ["token"]),
  "agents.refs.search": b("Find agents and results to mention", read),
  "agents.backlinks.list": b("List what links to an agent's page", read),
  "agents.capacity.get": { ...b("Show memory pressure and job computers", read), cli: { group: "agents", verb: "capacity" }, mcp: { server: "agents", name: "agents_capacity" } },
  "agents.capacity.reclaim": b("Reclaim idle memory and disk", []),
  "agents.capacity.dismiss": b("Dismiss a reclaim suggestion", ["token"]),
  "agents.capacity.quoteJobComputer": b("Price a temporary job computer", ["token"]),
  "agents.capacity.createJobComputer": b("Approve a temporary job computer", []),
  "agents.capacity.resumeArchive": b("Resume a job archive on a computer", []),
  "agents.capacity.keepArchive": b("Keep a job archive", ["token"]),
} as const satisfies Record<keyof typeof OPERATIONS, PublicApiBinding>;
