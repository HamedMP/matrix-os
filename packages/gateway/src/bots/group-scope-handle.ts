import { createHash } from "node:crypto";

export function groupBotScopeHandle(ownerId: string, scopeId: string, chatId: string, botId: string): string {
  return `scope_${createHash("sha256").update(`bot-group:${ownerId}:${scopeId}:${chatId}:${botId}`).digest("hex").slice(0, 32)}`;
}
