import { z } from "zod/v4";
import type { CanonicalChatMessage, CanonicalChatMessagePart } from "./canonical-chat.js";
import type { CanonicalChatDetailResponse } from "./canonical-chat-api.js";

export const CHAT_FOLLOW_UP_MAX_LENGTH = 360;
export const CHAT_FOLLOW_UP_TRAILER_PREFIX = "\n<!-- matrix-chat-follow-up:";
const commentEnd = "-->";

const suggestionText = z.string().trim().min(1).max(CHAT_FOLLOW_UP_MAX_LENGTH)
  .refine(text => !/^[/@]/.test(text) && !/[<>\u0000-\u0008\u000b-\u001f\u007f]/u.test(text));

export const ChatFollowUpSuggestionPartSchema = z.object({
  type: z.literal("follow_up_suggestion"),
  text: suggestionText,
}).strict();

export const ChatFollowUpSuggestionsVersionSchema = z.literal("1").optional();

export function chatFollowUpSuggestionsUrl(path: string, supported = true): string {
  return supported ? `${path}${path.includes("?") ? "&" : "?"}followUpSuggestions=1` : path;
}

export type ChatFollowUpDraft = { messageId: string; text: string };

export function chatMessageContentParts(parts: CanonicalChatMessage["parts"]): CanonicalChatMessagePart[] {
  return parts.filter(part => part.type !== "follow_up_suggestion");
}

/** The optional suffix belongs to the composer, outside the visible reply. */
export function splitChatFollowUp(value: string): { text: string; suggestion?: string } {
  const end = value.trimEnd();
  const start = end.lastIndexOf(CHAT_FOLLOW_UP_TRAILER_PREFIX);
  if (start < 0) return { text: value };

  const payload = end.slice(start + CHAT_FOLLOW_UP_TRAILER_PREFIX.length);
  if (payload.includes("\n")) return { text: value };

  const text = end.slice(0, start).trimEnd();
  // Streaming and retries can leave a partial suffix. Never promote it to a draft.
  if (!payload.endsWith(commentEnd) || payload.length > CHAT_FOLLOW_UP_MAX_LENGTH * 6 + 8) return { text };
  try {
    const parsed = suggestionText.safeParse(JSON.parse(payload.slice(0, -commentEnd.length)));
    return parsed.success ? { text, suggestion: parsed.data } : { text };
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return { text };
    throw error;
  }
}

/** Read the latest reply from a canonical Chat snapshot in display order. */
export function canonicalChatFollowUp(
  detail: Pick<CanonicalChatDetailResponse, "record" | "messages" | "runs">,
): ChatFollowUpDraft | undefined {
  const record = detail.record;
  if (!record || record.activeRun || record.chat.lifecycle !== "active"
    || record.chat.ownerScope.type !== "personal" || record.chat.collaboration?.mode === "shared") return;

  const latest = detail.messages.findLast(message => message.role === "user" || message.role === "assistant");
  if (latest?.role !== "assistant" || latest.state !== "committed" || latest.chatId !== record.chat.id) return;
  const run = detail.runs.find(candidate => candidate.id === latest.runId && candidate.turnId === latest.turnId);
  if (!run || run.status !== "completed" || run.context?.agent || run.context?.projectSetupDraft
    || detail.runs.some(candidate => candidate.turnId === run.turnId && candidate.attempt > run.attempt)) return;

  const suggestion = latest.parts.find(part => part.type === "follow_up_suggestion");
  if (suggestion) return { messageId: latest.id, text: suggestion.text };
}
