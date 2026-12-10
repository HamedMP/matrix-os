import type { McpBuiltinId } from "@matrix-os/contracts/public-api/mcp";

const memoryTools = new Set(["remember", "recall", "forget", "list_memories", "memory_search", "qmd_search", "search_conversations"]);
const ipcPrefix = "mcp__matrix-os-ipc__";

export function ipcBuiltinGroup(name: string): Exclude<McpBuiltinId, "matrix-browser"> {
  const tool = name.startsWith(ipcPrefix) ? name.slice(ipcPrefix.length) : name;
  if (tool.startsWith("agents_") || tool.startsWith("terminal_")) return "matrix-agents";
  if (memoryTools.has(tool)) return "matrix-memory";
  return "matrix-core";
}
