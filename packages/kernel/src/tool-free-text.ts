import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Every built-in Claude Code tool, denied by name. `tools: []` already offers none; this list is the second layer in
 * case a runtime ignores the empty set. `allowedTools` is auto-approve, not a filter, so it is never set.
 */
export const CLAUDE_BUILT_IN_TOOLS = [
  "Agent", "Task", "Bash", "BashOutput", "KillBash", "KillShell", "Read", "Write", "Edit", "MultiEdit", "NotebookEdit",
  "NotebookRead", "Glob", "Grep", "LS", "WebFetch", "WebSearch", "TodoWrite", "ExitPlanMode", "ListMcpResources",
  "ReadMcpResource", "Skill", "SlashCommand", "AskUserQuestion", "Monitor",
] as const;

/** The model asked for a tool. The run was aborted before anything executed. */
export class ToolUseRefusedError extends Error {
  constructor() {
    super("Tool use is not allowed in this run");
    this.name = "ToolUseRefusedError";
  }
}

export interface ToolFreeTextOptions {
  prompt: string;
  /** Fixed by the caller; never built from untrusted text. */
  systemPrompt: string;
  model: string;
  /** The complete child environment: the SDK passes nothing else through. */
  env: Record<string, string>;
  signal: AbortSignal;
  maxBudgetUsd?: number;
}

const TOOL_BLOCKS = new Set(["tool_use", "server_tool_use", "mcp_tool_use"]);

function requestsTool(message: unknown): boolean {
  const content = (message as { message?: { content?: unknown } }).message?.content;
  return Array.isArray(content) && content.some((block) => TOOL_BLOCKS.has((block as { type?: unknown })?.type as string));
}

/**
 * One hidden, tool-free Claude turn: no tools, no MCP, no agents, no settings, hooks or CLAUDE.md from disk, no
 * persisted session, one turn, an empty private working folder. A tool request (assistant `tool_use`, a PreToolUse
 * hook call or a permission prompt) aborts the run and rejects with {@link ToolUseRefusedError}; nothing executes.
 */
export async function generateToolFreeText(options: ToolFreeTextOptions): Promise<{ text: string }> {
  options.signal.throwIfAborted();
  // mkdtemp creates the folder with mode 0700.
  const cwd = await mkdtemp(join(tmpdir(), "matrix-tool-free-"));
  const controller = new AbortController();
  let refused = false;
  const refuse = () => {
    refused = true;
    controller.abort();
  };
  const abort = () => controller.abort();
  options.signal.addEventListener("abort", abort, { once: true });
  if (options.signal.aborted) controller.abort();
  try {
    const { query } = await import("@anthropic-ai/claude-agent-sdk");
    const response = query({
      prompt: options.prompt,
      options: {
        cwd, env: options.env, model: options.model, abortController: controller,
        tools: [], disallowedTools: [...CLAUDE_BUILT_IN_TOOLS], mcpServers: {}, strictMcpConfig: true, agents: {},
        settingSources: [], persistSession: false, permissionMode: "dontAsk",
        systemPrompt: options.systemPrompt, maxTurns: 1, maxBudgetUsd: options.maxBudgetUsd ?? 0.5,
        hooks: {
          PreToolUse: [{
            hooks: [async () => {
              refuse();
              return { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "deny" as const, permissionDecisionReason: "Tools are unavailable" } };
            }],
          }],
        },
        canUseTool: async () => {
          refuse();
          return { behavior: "deny" as const, message: "Tools are unavailable", interrupt: true };
        },
      },
    });
    try {
      for await (const message of response) {
        if (refused) throw new ToolUseRefusedError();
        options.signal.throwIfAborted();
        if (message.type === "assistant" && requestsTool(message)) {
          refuse();
          throw new ToolUseRefusedError();
        }
        if (message.type === "result") {
          if (message.subtype !== "success" || message.is_error || message.result.length > 64_000) {
            throw new Error("Tool-free generation failed");
          }
          return { text: message.result };
        }
      }
      throw new Error("Tool-free generation returned no result");
    } finally {
      response.close();
    }
  } catch (error: unknown) {
    if (refused) throw new ToolUseRefusedError();
    throw error;
  } finally {
    options.signal.removeEventListener("abort", abort);
    await rm(cwd, { recursive: true, force: true });
  }
}
