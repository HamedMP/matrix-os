import { z } from "zod/v4";
import { API_TIMEOUT_MS, GATEWAY_BASE, defaultFetcher, errorResult, gatewayAuthHeaders, textResult, type GatewayFetcher, type ToolResult } from "./integration-gateway.js";

/**
 * Matrix Core MCP memory tools (spec 2783 C2). The gateway decides what is stored: Pause, the chat's "Remember this
 * chat" switch, suppressions and grounding all apply there, and the owner sees every stored item in Memory.
 */
export const MEMORY_TOOL_NAMES = ["memory_remember", "memory_recall"] as const;

const RememberSchema = z.object({
  content: z.string().trim().min(1).max(4096)
    .describe("One durable fact or preference, in a short sentence about the owner (\"Prefers TypeScript\")."),
  kind: z.enum(["preference", "fact", "instruction", "episode"]).optional().describe("Default: fact"),
  scope: z.enum(["everywhere", "project", "private"]).optional().describe("Default: everywhere. Use project for facts about this project only."),
});
const RecallSchema = z.object({
  query: z.string().trim().max(200).optional().describe("Words to search for. Omit to get the memories most relevant to this chat."),
  limit: z.number().int().min(1).max(24).optional(),
});

const UNAVAILABLE = "Memory is unavailable right now. Continue without it.";

async function post(fetcher: GatewayFetcher, path: string, body: unknown): Promise<unknown> {
  const response = await fetcher(`${GATEWAY_BASE}${path}`, {
    method: "POST", headers: gatewayAuthHeaders(), body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`MemoryHttp${response.status}`);
  const text = await response.text();
  if (text.length > 256 * 1024) throw new Error("MemoryResponseTooLarge");
  return JSON.parse(text);
}

export async function memoryRememberHandler(raw: unknown, fetcher: GatewayFetcher = defaultFetcher()): Promise<ToolResult> {
  try {
    const input = RememberSchema.parse(raw);
    const result = await post(fetcher, "/api/memory/remember", input) as { stored?: unknown; text?: unknown };
    const text = typeof result.text === "string" ? result.text.slice(0, 300) : UNAVAILABLE;
    return result.stored === true ? textResult(text) : errorResult(text);
  } catch (error: unknown) {
    console.warn("[memory-tool] remember failed:", error instanceof Error ? error.name : "UnknownError");
    return errorResult(UNAVAILABLE);
  }
}

export async function memoryRecallHandler(raw: unknown, fetcher: GatewayFetcher = defaultFetcher()): Promise<ToolResult> {
  try {
    const input = RecallSchema.parse(raw);
    const result = await post(fetcher, "/api/memory/recall", input) as { memories?: Array<{ content?: unknown; pinned?: unknown }> };
    const lines = (result.memories ?? []).flatMap((memory) => typeof memory.content === "string"
      ? [`- ${memory.pinned === true ? "(pinned) " : ""}${memory.content}`] : []);
    return textResult(lines.length ? `What the owner has told Matrix:\n${lines.join("\n")}` : "No memories match.");
  } catch (error: unknown) {
    console.warn("[memory-tool] recall failed:", error instanceof Error ? error.name : "UnknownError");
    return errorResult(UNAVAILABLE);
  }
}

export function memoryToolDefinitions(fetcher?: GatewayFetcher) {
  return [
    {
      name: MEMORY_TOOL_NAMES[0],
      description: "Offer one durable fact about the owner for Matrix to remember across chats. Use only for facts the owner stated "
        + "or clearly confirmed. The owner sees and can undo everything saved; if memory is off, nothing is saved and you are told so.",
      schema: RememberSchema,
      annotations: { readOnlyHint: false, destructiveHint: false },
      handler: (raw: unknown) => memoryRememberHandler(raw, fetcher),
    },
    {
      name: MEMORY_TOOL_NAMES[1],
      description: "Read what the owner has told Matrix to remember, to personalise this answer.",
      schema: RecallSchema,
      annotations: { readOnlyHint: true, destructiveHint: false },
      handler: (raw: unknown) => memoryRecallHandler(raw, fetcher),
    },
  ] as const;
}
