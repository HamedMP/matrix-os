import { readFile } from "node:fs/promises";
import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { failure, resetAt, type ProviderAdapter, type ProviderSession } from "../provider/ProviderAdapter.ts";
import { normalizeClaudeTurnTokenUsage } from "../provider/ClaudeTurnTokenUsage.ts";
import { planClaudeSkillDispatch } from "../tools/skill-mentions.ts";
import { claudeSkills } from "../tools/skills.ts";

type Block = Exclude<SDKUserMessage["message"]["content"], string>[number];

async function* prompt(input: ProviderSession): AsyncGenerator<SDKUserMessage> {
  const blocks: Block[] = await Promise.all(
    input.images.map(async (image): Promise<Block> => ({
      type: "image",
      source: { type: "base64", media_type: image.mimeType, data: (await readFile(image.path)).toString("base64") },
    })),
  );
  const skills = input.text.includes("$") ? new Set((await claudeSkills(input.cwd)).map((skill) => skill.name)) : null;
  const dispatch = skills ? planClaudeSkillDispatch(input.text, (name) => skills.has(name)) : undefined;
  const texts = dispatch ? [dispatch.leadingText, dispatch.commandText] : [input.text];
  for (const text of texts) if (text?.trim()) blocks.push({ type: "text", text });
  yield { type: "user", message: { role: "user", content: blocks }, parent_tool_use_id: null };
}

function mcpNotices(input: ProviderSession, servers: readonly { name: string; status: string }[], told: Set<string>) {
  for (const server of servers) {
    if (server.status !== "needs-auth" || server.name.startsWith("claude.ai ") || told.has(server.name)) continue;
    told.add(server.name);
    input.notice(
      `The ${server.name} MCP server is not signed in`,
      "Run claude in a terminal, then /mcp, to sign in.",
      server.name,
    );
  }
}

export const claude: ProviderAdapter = async (input) => {
  const abortController = new AbortController();
  const abort = () => abortController.abort();
  input.signal.addEventListener("abort", abort, { once: true });
  const runtime = query({
    prompt: prompt(input),
    options: {
      abortController,
      pathToClaudeCodeExecutable: input.binary,
      cwd: input.cwd,
      model: input.selection.model,
      ...(input.selection.effort ? { effort: input.selection.effort } : {}),
      ...(input.nativeThreadId ? { resume: input.nativeThreadId } : {}),
      ...(input.fork && input.nativeThreadId ? { forkSession: true } : {}),
      permissionMode: "default",
      includePartialMessages: true,
      promptSuggestions: false,
      tools: { type: "preset", preset: "claude_code" },
      settingSources: ["user", "project", "local"],
      canUseTool: async (name, params, options) => {
        const command =
          name === "Bash" && typeof params.command === "string" ? params.command : `${name} ${JSON.stringify(params)}`;
        const allowed = await input.approve(command, options.signal);
        return allowed
          ? { behavior: "allow", updatedInput: params }
          : { behavior: "deny", message: "Permission denied." };
      },
    },
  });
  let messageId = "";
  const snapshots = new Set<string>();
  const streamBlocks = new Map<number, string>();
  const nextBlockIndex = new Map<string, number>();
  const snapshotBlockIndex = new Map<string, number>();
  function blockId(indices: Map<string, number>, id: string, type: "text" | "thinking") {
    const key = id + ":" + type;
    const index = indices.get(key) ?? 0;
    indices.set(key, index + 1);
    return key + ":" + index;
  }
  let hasText = false;
  let hasSubagents = false;
  let limit: string | null = null;
  let errorCode: string | undefined;
  const startup = setTimeout(abort, 60000);
  const told = new Set<string>();
  let mcpCheck: NodeJS.Timeout | undefined;
  try {
    for await (const message of runtime) {
      if (message.type === "system" && message.subtype === "init") {
        clearTimeout(startup);
        input.started(message.session_id);
        const servers = message.mcp_servers ?? [];
        mcpNotices(input, servers, told);
        if (servers.some((server) => server.status === "pending"))
          mcpCheck = setTimeout(() => {
            runtime.mcpServerStatus().then(
              (statuses) => mcpNotices(input, statuses, told),
              (error: unknown) => {
                if (!(error instanceof Error)) throw error;
              },
            );
          }, 3000);
      }
      if (message.type === "rate_limit_event" && message.rate_limit_info.status === "rejected") {
        limit = resetAt(message.rate_limit_info.resetsAt);
        errorCode = "rate_limit";
      }
      if (message.type === "stream_event" && !message.parent_tool_use_id) {
        const event = message.event;
        if (event.type === "message_start") {
          messageId = event.message.id;
          streamBlocks.clear();
        } else if (event.type === "content_block_start") {
          const block = event.content_block;
          if (block.type !== "text" && block.type !== "thinking") continue;
          const key = blockId(nextBlockIndex, messageId, block.type);
          streamBlocks.set(event.index, key);
          if (block.type === "thinking") input.delta(key, "reasoning", block.thinking);
          else {
            input.delta(key, "assistant_message", block.text);
            if (block.text) hasText = true;
          }
        } else if (event.type === "content_block_delta") {
          const key = streamBlocks.get(event.index);
          if (!key) continue;
          if (event.delta.type === "text_delta") {
            input.delta(key, "assistant_message", event.delta.text);
            hasText = true;
          }
          if (event.delta.type === "thinking_delta") input.delta(key, "reasoning", event.delta.thinking);
        } else if (event.type === "content_block_stop") {
          streamBlocks.delete(event.index);
        }
      }
      if (message.type === "assistant") {
        if (message.error) errorCode = message.error;
        if (message.parent_tool_use_id) {
          hasSubagents = true;
          continue;
        }
        if (snapshots.has(message.uuid)) continue;
        snapshots.add(message.uuid);
        for (const block of message.message.content) {
          if (block.type === "text") {
            input.delta(blockId(snapshotBlockIndex, message.message.id, "text"), "assistant_message", block.text, true);
            hasText = true;
          }
          if (block.type === "thinking")
            input.delta(blockId(snapshotBlockIndex, message.message.id, "thinking"), "reasoning", block.thinking, true);
          if (block.type === "tool_use") {
            const preview = JSON.stringify(block.input);
            input.tool(block.id, { name: block.name, title: block.name, inputPreview: preview, status: "running" });
          }
        }
      }
      if (message.type === "user" && Array.isArray(message.message.content) && !message.parent_tool_use_id) {
        for (const block of message.message.content) {
          if (block.type === "tool_result") {
            const output = typeof block.content === "string" ? block.content : JSON.stringify(block.content ?? "");
            input.tool(block.tool_use_id, {
              outputBytes: Buffer.byteLength(output),
              status: block.is_error ? "failed" : "completed",
            });
          }
        }
      }
      if (message.type === "result") {
        const success = message.subtype === "success" && !message.is_error;
        const usage = normalizeClaudeTurnTokenUsage(message, hasSubagents, success ? "completed" : "failed");
        if (!success) {
          const reason = message.subtype === "success" ? message.result : message.errors.join(" ");
          return { status: "failed", failure: failure(errorCode ?? reason, limit), usage };
        }
        if (!hasText && message.result) input.delta("result", "assistant_message", message.result, true);
        return { status: "completed", usage };
      }
    }
    throw new Error("Claude stream ended");
  } finally {
    clearTimeout(startup);
    clearTimeout(mcpCheck);
    input.signal.removeEventListener("abort", abort);
    runtime.close();
  }
};
