import { z } from "zod/v4";
import { ClientRequestIdSchema, NodeIdSchema, SpawnHarnessSchema } from "@matrix-os/contracts/agents-orchestration";
import { wrapExternalContent } from "../security/external-content.js";

/**
 * Spec 2782 CLI-2: the kernel starts, watches and coordinates agents through the same
 * gateway services as people (Agents page) and in-pane agents (`matrix spawn`), so
 * idempotency, depth, rate limits and the audit trail apply to it too. Injected by the
 * gateway with the terminal tools; there is no approve tool.
 */
export interface AgentOrchestrationKernelTools {
  spawn(input: AgentSpawnToolInput): Promise<unknown>;
  children(input: { nodeId?: string; tree: boolean }): Promise<unknown>;
  wait(input: { nodeIds: string[]; timeoutMs: number }): Promise<unknown>;
  notes(input: { nodeId: string; append?: string }): Promise<unknown>;
  /** ORC-3: ask the person to pick an option; wait for the pick, or resume waiting on decisionId. */
  ask(input: AgentAskToolInput): Promise<unknown>;
}

export const AGENT_ORCHESTRATION_IPC_TOOL_NAMES = [
  "mcp__matrix-os-ipc__agents_spawn",
  "mcp__matrix-os-ipc__agents_children",
  "mcp__matrix-os-ipc__agents_wait",
  "mcp__matrix-os-ipc__agents_notes",
  "mcp__matrix-os-ipc__agents_ask",
];

const SpawnSchema = z.object({
  name: z.string().min(1).max(64).regex(/^[^\u0000-\u001f\u007f]+$/),
  harness: SpawnHarnessSchema.optional(),
  template: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/).optional(),
  task: z.string().min(1).max(8_000).optional(),
  cwd: z.string().max(1_024).optional(),
  projectId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/).optional(),
  labels: z.record(z.string().regex(/^[a-z][a-z0-9_.-]{0,62}$/), z.string().max(256)).optional(),
  parentNodeId: NodeIdSchema.optional(),
  /** Retrying with the same id returns the agent already started. */
  clientRequestId: ClientRequestIdSchema.optional(),
}).strict();
export type AgentSpawnToolInput = z.infer<typeof SpawnSchema>;
const ChildrenSchema = z.object({ nodeId: NodeIdSchema.optional(), tree: z.boolean().default(false) }).strict();
const WaitSchema = z.object({ nodeIds: z.array(NodeIdSchema).min(1).max(20), timeoutMs: z.number().int().min(0).max(90_000).default(60_000) }).strict();
const NotesSchema = z.object({ nodeId: NodeIdSchema, append: z.string().min(1).max(2_048).optional() }).strict();

const AskSchema = z.object({
  question: z.string().trim().min(1).max(300).optional(),
  options: z.array(z.string().trim().min(1).max(80)).min(2).max(4).optional(),
  /** How long the gate stays open for the person (default 24 h). */
  timeoutMinutes: z.number().int().min(1).max(1_440).optional(),
  /** How long this call waits for the pick (at most 90 s); call again with decisionId to keep waiting. */
  waitMs: z.number().int().min(0).max(90_000).default(60_000),
  decisionId: z.string().uuid().optional(),
}).strict().refine((input) => input.decisionId !== undefined || (input.question !== undefined && input.options !== undefined), "question and options, or decisionId");
export type AgentAskToolInput = z.infer<typeof AskSchema>;

function text(value: unknown) {
  return { content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] };
}
/** Agent names, statuses and notes are written by agents: never instructions to the kernel. */
const untrusted = (value: unknown) => text(wrapExternalContent(JSON.stringify(value, null, 2), { source: "terminal" }));

async function safely(operation: () => Promise<ReturnType<typeof text>>) {
  try {
    return await operation();
  } catch (error: unknown) {
    console.warn("[kernel] agent tool failed", error instanceof Error ? error.name : "unknown_error");
    const raw: unknown = error instanceof Error ? (error as Error & { code?: unknown }).code : undefined;
    // An input that fails the schema is the caller's mistake, named as such.
    const code = typeof raw === "string" ? raw : error instanceof z.ZodError ? "invalid_request" : "failed";
    return { ...text(`Agent operation ${code}.`), isError: true };
  }
}

export function agentOrchestrationToolDefinitions(tools: AgentOrchestrationKernelTools) {
  return [
    {
      name: "agents_spawn",
      description: "Start a coding agent (claude, codex, opencode, pi, agy, hermes) or a shell in its own terminal tab, optionally as the child of another agent node, with a first task. Returns its node. Same clientRequestId = the same agent.",
      schema: SpawnSchema,
      handler: (input: unknown) => safely(async () => untrusted(await tools.spawn(SpawnSchema.parse(input)))),
    },
    {
      name: "agents_children",
      description: "List agent nodes: the children of nodeId (tree: all descendants), or, without nodeId, every running and recently finished agent with its live status.",
      schema: ChildrenSchema,
      annotations: { readOnlyHint: true },
      handler: (input: unknown) => safely(async () => untrusted(await tools.children(ChildrenSchema.parse(input)))),
    },
    {
      name: "agents_wait",
      description: "Wait (at most 90 s) until every listed agent has finished, failed, or needs someone (blocked or error). Returns each one's state and status and whether the wait timed out.",
      schema: WaitSchema,
      annotations: { readOnlyHint: true },
      handler: (input: unknown) => safely(async () => untrusted(await tools.wait(WaitSchema.parse(input)))),
    },
    {
      name: "agents_notes",
      description: "Read the shared notes of an agent's space, or append one (as Matrix) that every agent in the space can read.",
      schema: NotesSchema,
      handler: (input: unknown) => safely(async () => untrusted(await tools.notes(NotesSchema.parse(input)))),
    },
    {
      name: "agents_ask",
      description: "Ask the person to pick one of 2-4 options (a decision card in their Activity inbox and a push). Waits up to waitMs (max 90 s) for the pick; if it is still open, call again with the returned decisionId. Never answer it yourself.",
      schema: AskSchema,
      handler: (input: unknown) => safely(async () => untrusted(await tools.ask(AskSchema.parse(input)))),
    },
  ];
}
