import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBlackboardIpcServer } from "./ipc-server.js";
import { BLACKBOARD_IPC_TOOL_NAMES, BLACKBOARD_MCP_SERVER, type BlackboardToolDeps } from "./tools/blackboard.js";
import { COMPOSE_SYSTEM_PROMPT } from "./tools/blackboard-prompt.js";

/**
 * One compose turn through the Agent SDK (spec 2797 → Kernel generation
 * pipeline). The turn sees only the eight blackboard tools: no built-in tools,
 * no other MCP server, no project settings or skills, no saved session. A
 * PreToolUse hook denies anything else even if a later SDK adds tools.
 */
export interface ComposeKernelTurnOptions {
  deps: BlackboardToolDeps;
  /** The system prompt the gateway built (instructions plus the skill); the instructions alone when absent. */
  system?: string;
  prompt: string;
  model: string;
  /** The launch environment for the turn's own credential (an owner key or login), from the gateway. */
  env: Record<string, string | undefined>;
  signal: AbortSignal;
  maxTurns?: number;
}

export interface ComposeKernelTurnResult {
  /** The model's closing text: the reply card when the turn answered a question. */
  text: string;
  tokensIn: number;
  tokensOut: number;
}

const DEFAULT_MAX_TURNS = 30;
const MAX_REPLY = 4_000;
const ALLOWED = new Set(BLACKBOARD_IPC_TOOL_NAMES);

export function composeToolGuard() {
  return async (input: unknown) => {
    const name = (input as { tool_name?: unknown } | null)?.tool_name;
    if (typeof name === "string" && ALLOWED.has(name)) return {};
    return {
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "Only blackboard tools run in a compose turn" },
    };
  };
}

export async function runComposeKernelTurn(options: ComposeKernelTurnOptions): Promise<ComposeKernelTurnResult> {
  options.signal.throwIfAborted();
  const server = await createBlackboardIpcServer(options.deps);
  const cwd = await mkdtemp(join(tmpdir(), "matrix-compose-"));
  const controller = new AbortController();
  const abort = () => controller.abort();
  options.signal.addEventListener("abort", abort, { once: true });
  if (options.signal.aborted) controller.abort();
  try {
    const { query } = await import("@anthropic-ai/claude-agent-sdk");
    const response = query({
      prompt: options.prompt,
      options: {
        cwd, env: options.env, model: options.model,
        abortController: controller,
        tools: [],
        mcpServers: { [BLACKBOARD_MCP_SERVER]: server },
        strictMcpConfig: true,
        allowedTools: [...BLACKBOARD_IPC_TOOL_NAMES],
        settingSources: [],
        persistSession: false,
        systemPrompt: options.system ?? COMPOSE_SYSTEM_PROMPT,
        maxTurns: options.maxTurns ?? DEFAULT_MAX_TURNS,
        canUseTool: async () => ({ behavior: "deny" as const, message: "Only blackboard tools run in a compose turn" }),
        hooks: { PreToolUse: [{ matcher: ".*", hooks: [composeToolGuard()] }] },
      } as Parameters<typeof query>[0]["options"],
    });
    try {
      for await (const message of response) {
        options.signal.throwIfAborted();
        if (message.type !== "result") continue;
        const usage = (message as { usage?: { input_tokens?: number; output_tokens?: number } }).usage;
        const text = message.subtype === "success" && !message.is_error ? message.result.slice(0, MAX_REPLY) : "";
        return { text, tokensIn: usage?.input_tokens ?? 0, tokensOut: usage?.output_tokens ?? 0 };
      }
      throw new Error("Compose turn returned no result");
    } finally {
      response.close();
    }
  } finally {
    options.signal.removeEventListener("abort", abort);
    await rm(cwd, { recursive: true, force: true });
  }
}
