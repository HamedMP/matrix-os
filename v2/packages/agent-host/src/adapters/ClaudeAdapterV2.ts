import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { failure, resetAt, type ProviderAdapter } from "../provider/ProviderAdapter.ts";
import { normalizeClaudeTurnTokenUsage } from "../provider/ClaudeTurnTokenUsage.ts";

async function* prompt(text: string): AsyncGenerator<SDKUserMessage> {
  yield { type: "user", message: { role: "user", content: text }, parent_tool_use_id: null };
}

export const claude: ProviderAdapter = async (input) => {
  const abortController = new AbortController();
  const abort = () => abortController.abort();
  input.signal.addEventListener("abort", abort, { once: true });
  const runtime = query({
    prompt: prompt(input.text),
    options: {
      abortController,
      pathToClaudeCodeExecutable: input.binary,
      cwd: process.cwd(),
      model: input.selection.model,
      ...(input.selection.effort ? { effort: input.selection.effort } : {}),
      ...(input.nativeThreadId ? { resume: input.nativeThreadId } : {}),
      permissionMode: "default",
      includePartialMessages: true,
      promptSuggestions: false,
      tools: { type: "preset", preset: "claude_code" },
      settingSources: [],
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
  try {
    for await (const message of runtime) {
      if (message.type === "system" && message.subtype === "init") {
        clearTimeout(startup);
        input.started(message.session_id);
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
    input.signal.removeEventListener("abort", abort);
    runtime.close();
  }
};
