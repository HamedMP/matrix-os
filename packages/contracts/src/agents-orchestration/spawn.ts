import { z } from "zod/v4";
import { ClientRequestIdSchema } from "#agents-orchestration/inbox";
import { TerminalCallerInputSchema } from "#agents-orchestration/approvals";

/** Spawning panes, tabs and spaces (spec 2782 SPN-1..10). */
export const SpawnTargetSchema = z.enum(["split_right", "split_below", "tab", "space", "computer"]);
export type SpawnTarget = z.infer<typeof SpawnTargetSchema>;
export const SpawnLifetimeSchema = z.enum(["outlive", "end_with_parent"]);
/** Agents the picker offers (SPN-2, Antigravity per ENG-731); `shell` is a plain terminal. */
export const SpawnHarnessSchema = z.enum(["claude", "codex", "opencode", "pi", "agy", "hermes", "shell"]);
export type SpawnHarness = z.infer<typeof SpawnHarnessSchema>;
export const MAX_SPAWN_DEPTH = 4;
export const NodeIdSchema = z.string().min(1).max(400).regex(/^[A-Za-z0-9_.:-]+$/);
const LabelsSchema = z.record(z.string().regex(/^[a-z][a-z0-9_.-]{0,62}$/), z.string().max(256).regex(/^[^\u0000-\u001f\u007f]*$/))
  .refine((labels) => Object.keys(labels).length <= 32, { message: "Too many labels" });

export const SpawnRequestSchema = z.object({
  target: SpawnTargetSchema.default("tab"),
  computerId: z.string().min(1).max(64).optional(),
  harness: SpawnHarnessSchema.optional(),
  template: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/).optional(),
  task: z.string().min(1).max(8_000).optional(),
  name: z.string().min(1).max(64).regex(/^[^\u0000-\u001f\u007f]+$/),
  labels: LabelsSchema.optional(),
  /** Home-relative or absolute inside the home; resolved with resolveWithinHome. */
  cwd: z.string().max(1_024).optional(),
  projectId: z.string().regex(/^(?:[a-z0-9][a-z0-9-]{0,63}|proj_[A-Za-z0-9_-]{1,128})$/).optional(),
  background: z.boolean().default(true),
  lifetime: SpawnLifetimeSchema.default("outlive"),
  keep: z.boolean().default(true),
  pinSide: z.boolean().default(false),
  parentNodeId: NodeIdSchema.optional(),
  /** When an agent spawns from inside a terminal, its own pane is the parent. */
  caller: TerminalCallerInputSchema.optional(),
  spaceId: z.string().uuid().optional(),
  clientRequestId: ClientRequestIdSchema,
}).strict().refine((input) => !(input.harness && input.template), { message: "Use harness or template, not both" });
export type SpawnRequest = z.infer<typeof SpawnRequestSchema>;

export function spawnedNodeId(computerId: string | null | undefined, tab: { workspaceId: string; tabId: string }, incarnation: string): string {
  return `${computerId ?? "local"}:${tab.workspaceId}:${tab.tabId}:${incarnation}`;
}

export const AgentNodeStateSchema = z.enum(["starting", "live", "finished", "removed", "failed"]);
export const AgentNodeSchema = z.object({
  id: NodeIdSchema,
  computerId: z.string().max(64).nullable(),
  workspaceId: z.string().min(1).max(128),
  tabId: z.string().min(1).max(128),
  parentNodeId: NodeIdSchema.nullable(),
  spaceId: z.string().uuid().nullable(),
  name: z.string().min(1).max(64),
  labels: z.record(z.string(), z.string()),
  harness: SpawnHarnessSchema.nullable(),
  template: z.string().max(64).nullable(),
  /** Placement intent; renderers apply it (splits are views, spec 2772). */
  placement: SpawnTargetSchema,
  focus: z.boolean(),
  lifetime: SpawnLifetimeSchema,
  state: AgentNodeStateSchema,
  createdBy: z.enum(["user", "agent"]),
  depth: z.number().int().min(0).max(MAX_SPAWN_DEPTH),
  exitCode: z.number().int().nullable(),
  /** Live agent status (LIV-1): idle, working, done, blocked or error; null when unknown. */
  agentStatus: z.string().max(16).nullable(),
  statusMessage: z.string().max(180).nullable(),
  /** SES-1 menu state; archived sessions leave Running and list under Archived (SES-2). */
  pinned: z.boolean(),
  archived: z.boolean(),
  revision: z.number().int().min(1),
  createdAt: z.string(),
  lastProgressAt: z.string(),
  /** The current node's timed non-working report, if the caller requested reply facts. */
  lastReplyAt: z.string().datetime().nullable().optional(),
}).strict();
export type AgentNode = z.infer<typeof AgentNodeSchema>;

export const SpawnResponseSchema = z.object({
  node: AgentNodeSchema,
  /** The same clientRequestId was already spawned: this is that node. */
  replayed: z.boolean(),
}).strict();
export type SpawnResponse = z.infer<typeof SpawnResponseSchema>;

export const NodeChildrenQuerySchema = z.object({ tree: z.enum(["0", "1"]).optional() }).strict();
export const MAX_NODE_CHILDREN = 1_000;
export const NodeChildrenResponseSchema = z.object({
  node: AgentNodeSchema,
  children: z.array(AgentNodeSchema).max(MAX_NODE_CHILDREN),
}).strict();
export type NodeChildrenResponse = z.infer<typeof NodeChildrenResponseSchema>;

export const ArchivedSessionsResponseSchema = z.object({ nodes: z.array(AgentNodeSchema).max(50), nextBefore: z.string().nullable() }).strict();
export const NodesListResponseSchema = z.object({ nodes: z.array(AgentNodeSchema).max(1_000) }).strict();

/** MSG-1: text into a node's pane, wrapped in the sender envelope. An agent sends as itself. */
export const NodeSendRequestSchema = z.object({
  text: z.string().min(1).max(4_000),
  caller: TerminalCallerInputSchema.optional(),
}).strict();

/** MSG-1 `matrix send --label k=v`: every child of the caller with those labels, at most 20. */
export const LabelSendRequestSchema = z.object({
  caller: TerminalCallerInputSchema,
  labels: LabelsSchema,
  text: z.string().min(1).max(4_000),
}).strict();
export const LabelSendOutcomeSchema = z.object({
  nodeId: NodeIdSchema,
  name: z.string().max(64),
  outcome: z.enum(["delivered", "blocked", "failed"]),
}).strict();
export type LabelSendOutcome = z.infer<typeof LabelSendOutcomeSchema>;
export const LabelSendResponseSchema = z.object({ outcomes: z.array(LabelSendOutcomeSchema).max(20) }).strict();

/** MSG-2/3: append-only shared notes per space (or root), 500 × 2 KiB, oldest evicted with a marker. */
export const SpaceNoteSchema = z.object({
  id: z.string().uuid(),
  author: z.string().min(1).max(80),
  text: z.string().min(1).max(2_048),
  createdAt: z.string(),
}).strict();
export type SpaceNote = z.infer<typeof SpaceNoteSchema>;
export const NotesResponseSchema = z.object({ notes: z.array(SpaceNoteSchema).max(500), olderEvicted: z.number().int().min(0) }).strict();
export const NoteAppendRequestSchema = z.object({
  text: z.string().min(1).max(2_048),
  caller: TerminalCallerInputSchema.optional(),
}).strict();
export const NodeStopRequestSchema = z.object({}).strict();
