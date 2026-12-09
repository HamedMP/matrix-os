import { z } from "zod/v4";
import type { AppOsOperation } from "#app-os/operations";
import type { AppOsScopeDefinition } from "#app-os/scopes";
import type { PublicApiBinding } from "#public-api/bindings";
import {
  AgentWaitInputSchema, AgentWaitResultSchema, AgentReadInputSchema, AgentReadResultSchema, AgentEventPageInputSchema, AgentEventPageSchema,
  AddReviewCommentsRequestSchema, AskDecisionRequestSchema, BroadcastRequestSchema, BroadcastResponseSchema, ChooseDecisionRequestSchema,
  CreateReviewBatchRequestSchema, ReviewBatchResponseSchema, SendReviewBatchRequestSchema, DecideApprovalRequestSchema, DecideApprovalResponseSchema,
  DecisionResponseSchema, InboxActRequestSchema, InboxActResponseSchema, InboxCountsSchema, InboxListResponseSchema,
  NodeChildrenResponseSchema, NodeIdSchema, NodesListResponseSchema, NotesResponseSchema, PickRaceRequestSchema,
  RaceResponseSchema, RacesListResponseSchema, SpaceNoteSchema, SpawnRequestSchema, SpawnResponseSchema, WaitGraphSchema,
} from "#agents-orchestration";

/**
 * WS-4 agents (spec 2782) as App OS operations: the Activity inbox, spawning and
 * watching agents, notes, races, decision gates and approvals. Served by the gateway
 * (`packages/gateway/src/agents/operations.ts`) behind `studio_v2_agents`.
 * Deciding an approval, choosing in a decision gate and picking a race winner are a
 * person's acts: `agents.approve` is human-only and never grantable.
 */
const Uuid = z.string().uuid();

export const SCOPES = {
  "agents.read": { tier: "ordinary", title: "See your agents, their status, notes and Activity inbox", warning: "" },
  "agents.write": {
    tier: "risky", title: "Start, message and stop agents and act on Activity items",
    warning: "Agents run commands on your Matrix computer with your access.",
  },
  "agents.approve": {
    tier: "risky", title: "Answer approvals and decisions, and pick race winners",
    warning: "Only you can answer these; Matrix never lets an app, view or token do it.", humanOnly: true,
  },
} as const satisfies Record<string, AppOsScopeDefinition>;

export const OPERATIONS = {
  "agents.nodes.read": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "terminal.observe", input: AgentReadInputSchema, output: AgentReadResultSchema },
  "agents.events": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.read", input: AgentEventPageInputSchema, output: AgentEventPageSchema },
  "agents.wait": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.read", input: AgentWaitInputSchema, output: AgentWaitResultSchema },
  "agents.inbox.list": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.read",
    input: z.strictObject({
      filter: z.enum(["all", "agents", "rabbits", "computers"]).default("all"),
      cursor: z.string().max(256).optional(),
      limit: z.number().int().min(1).max(100).default(50),
    }),
    output: InboxListResponseSchema,
  },
  "agents.inbox.counts": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.read", input: z.strictObject({}), output: InboxCountsSchema },
  "agents.inbox.act": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.write",
    input: z.strictObject({ itemId: Uuid, action: InboxActRequestSchema }),
    output: InboxActResponseSchema,
  },
  "agents.spawn": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.write", input: SpawnRequestSchema, output: SpawnResponseSchema },
  "agents.nodes.list": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.read", input: z.strictObject({}), output: NodesListResponseSchema },
  "agents.nodes.children": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.read",
    input: z.strictObject({ nodeId: NodeIdSchema, tree: z.boolean().default(false) }),
    output: NodeChildrenResponseSchema,
  },
  "agents.nodes.send": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.write",
    input: z.strictObject({ nodeId: NodeIdSchema, text: z.string().min(1).max(8_000) }),
    output: z.strictObject({ sent: z.literal(true) }),
  },
  "agents.nodes.stop": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.write",
    input: z.strictObject({ nodeId: NodeIdSchema }),
    output: z.strictObject({ stopped: z.literal(true) }),
  },
  "agents.notes.list": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.read",
    input: z.strictObject({ nodeId: NodeIdSchema }),
    output: NotesResponseSchema,
  },
  "agents.notes.append": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.write",
    input: z.strictObject({ nodeId: NodeIdSchema, text: z.string().min(1).max(2_048) }),
    output: z.strictObject({ note: SpaceNoteSchema }),
  },
  "agents.waitGraph.get": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.read", input: z.strictObject({}), output: WaitGraphSchema },
  "agents.races.list": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.read", input: z.strictObject({}), output: RacesListResponseSchema },
  "agents.races.get": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.read", input: z.strictObject({ raceId: Uuid }), output: RaceResponseSchema },
  "agents.races.pick": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.approve",
    input: z.strictObject({ raceId: Uuid, pick: PickRaceRequestSchema }),
    output: RaceResponseSchema,
  },
  "agents.decisions.ask": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.write", input: AskDecisionRequestSchema, output: DecisionResponseSchema },
  "agents.decisions.get": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.read", input: z.strictObject({ decisionId: Uuid }), output: DecisionResponseSchema },
  "agents.decisions.choose": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.approve",
    input: z.strictObject({ decisionId: Uuid, choice: ChooseDecisionRequestSchema }),
    output: DecisionResponseSchema,
  },
  "agents.broadcast": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.write", input: BroadcastRequestSchema, output: BroadcastResponseSchema },
  "agents.reviewBatches.create": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.write", input: CreateReviewBatchRequestSchema, output: ReviewBatchResponseSchema },
  "agents.reviewBatches.get": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.read", input: z.strictObject({ batchId: Uuid }), output: ReviewBatchResponseSchema },
  "agents.reviewBatches.add": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.write",
    input: z.strictObject({ batchId: Uuid, comments: AddReviewCommentsRequestSchema.shape.comments }),
    output: ReviewBatchResponseSchema,
  },
  "agents.reviewBatches.send": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.write",
    input: z.strictObject({ batchId: Uuid, nodeIds: SendReviewBatchRequestSchema.shape.nodeIds }),
    output: ReviewBatchResponseSchema,
  },
  "agents.approvals.decide": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.approve",
    input: z.strictObject({ approvalId: Uuid, decision: DecideApprovalRequestSchema }),
    output: DecideApprovalResponseSchema,
  },
} as const satisfies Record<string, AppOsOperation & { scope: string }>;

const read = ["app", "view", "token"] as const;
export const BINDINGS = {
  "agents.nodes.read": { title: "Read an agent terminal", stability: "beta", grantableTo: ["token"], http: true, cli: { group: "agents", verb: "read", positional: ["nodeId"], aliases: ["tail"] }, mcp: { server: "agents", name: "agents_read" } },
  "agents.events": { title: "Read the ordered agent event stream", stability: "beta", grantableTo: ["token"], http: true, cli: { group: "agents", verb: "events" }, mcp: { server: "agents", name: "agents_events" } },
  "agents.wait": { title: "Wait for an observed agent condition", stability: "beta", grantableTo: ["token"], http: true, cli: { group: "agents", verb: "wait", positional: ["nodeId"] }, mcp: { server: "agents", name: "agents_wait" } },
  "agents.inbox.list": { title: "List Activity inbox items", stability: "beta", grantableTo: read, http: true, cli: { group: "inbox", verb: "list" }, mcp: { server: "agents", name: "inbox" } },
  "agents.inbox.counts": { title: "Count Activity inbox items", stability: "beta", grantableTo: read, http: true },
  "agents.inbox.act": { title: "Act on an Activity item", stability: "beta", grantableTo: ["token"], http: true },
  "agents.spawn": { title: "Start an agent", stability: "beta", grantableTo: ["token"], http: true, cli: { group: "agents", verb: "spawn", positional: ["harness", "task"] }, mcp: { server: "agents", name: "spawn" } },
  "agents.nodes.list": { title: "List running and recent agents", stability: "beta", grantableTo: read, http: true, cli: { group: "agents", verb: "ls" }, mcp: { server: "agents", name: "list" } },
  "agents.nodes.children": { title: "List an agent's helpers", stability: "beta", grantableTo: read, http: true, cli: { group: "agents", verb: "children", positional: ["nodeId"] }, mcp: { server: "agents", name: "children" } },
  "agents.nodes.send": { title: "Send a message to an agent", stability: "beta", grantableTo: ["token"], http: true, cli: { group: "agents", verb: "send", positional: ["nodeId", "text"] }, mcp: { server: "agents", name: "send" } },
  "agents.nodes.stop": { title: "Stop an agent", stability: "beta", grantableTo: ["token"], http: true, cli: { group: "agents", verb: "stop", positional: ["nodeId"] }, mcp: { server: "agents", name: "stop" } },
  "agents.notes.list": { title: "Read a space's shared notes", stability: "beta", grantableTo: read, http: true, cli: { group: "agents", verb: "notes", positional: ["nodeId"] }, mcp: { server: "agents", name: "notes" } },
  "agents.notes.append": { title: "Add a shared note", stability: "beta", grantableTo: ["token"], http: true, cli: { group: "agents", verb: "note", positional: ["nodeId", "text"] }, mcp: { server: "agents", name: "add_note" } },
  "agents.waitGraph.get": { title: "Show which agents wait on which", stability: "beta", grantableTo: read, http: true },
  "agents.races.list": { title: "List races", stability: "beta", grantableTo: read, http: true, cli: { group: "agents", verb: "races" } },
  "agents.races.get": { title: "Show a race", stability: "beta", grantableTo: read, http: true },
  "agents.races.pick": { title: "Pick a race winner", stability: "beta", grantableTo: [], http: true },
  "agents.decisions.ask": { title: "Ask the person to pick an option", stability: "beta", grantableTo: ["token"], http: true, cli: { group: "agents", verb: "ask", positional: ["question"] }, mcp: { server: "agents", name: "ask" } },
  "agents.decisions.get": { title: "Read a decision", stability: "beta", grantableTo: read, http: true },
  "agents.decisions.choose": { title: "Answer a decision", stability: "beta", grantableTo: [], http: true },
  "agents.broadcast": { title: "Send one note to several agents", stability: "beta", grantableTo: ["token"], http: true, cli: { group: "agents", verb: "broadcast" }, mcp: { server: "agents", name: "broadcast" } },
  "agents.reviewBatches.create": { title: "Start a review batch", stability: "beta", grantableTo: ["token"], http: true },
  "agents.reviewBatches.get": { title: "Show a review batch", stability: "beta", grantableTo: read, http: true, cli: { group: "review", verb: "show" } },
  "agents.reviewBatches.add": { title: "Add comments to a review batch", stability: "beta", grantableTo: ["token"], http: true },
  "agents.reviewBatches.send": { title: "Send a review batch to agents", stability: "beta", grantableTo: ["token"], http: true, cli: { group: "review", verb: "send", positional: ["nodeId", "text"] } },
  "agents.approvals.decide": { title: "Answer an approval", stability: "beta", grantableTo: [], http: true },
} as const satisfies Record<string, PublicApiBinding>;
