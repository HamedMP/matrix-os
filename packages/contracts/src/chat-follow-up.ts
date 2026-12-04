import { z } from "zod/v4";
import type { CanonicalChatMessage, CanonicalChatMessagePart } from "#canonical-chat";
import type { CanonicalChatDetailResponse } from "#canonical-chat-api";

export const CHAT_FOLLOW_UP_MAX_LENGTH = 360;
export const CHAT_FOLLOW_UP_TRAILER_PREFIX = "\n<!-- matrix-chat-follow-up:";
const commentEnd = "-->";

const suggestionText = z.string().trim().min(1).max(CHAT_FOLLOW_UP_MAX_LENGTH)
  .refine(text => !/^[/@]/.test(text) && !/[<>\u0000-\u0008\u000b-\u001f\u007f]/u.test(text));

export const ChatFollowUpSuggestionPartSchema = z.object({
  type: z.literal("follow_up_suggestion"),
  text: suggestionText,
  // Stored only. HTTP/SSE projection removes this marker from the client part.
  grounded: z.literal(true).optional(),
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
  const parsed = suggestionText.safeParse(decodeChatFollowUpTrailer(payload));
  return parsed.success ? { text, suggestion: parsed.data } : { text };
}

export function decodeChatFollowUpTrailer(payload: string): unknown {
  const end = payload.trimEnd();
  // Streaming and retries can leave a partial suffix. Never promote it to a draft.
  if (!end.endsWith(commentEnd) || end.length > CHAT_FOLLOW_UP_MAX_LENGTH * 6 + 8 || end.includes("\n")) return undefined;
  try {
    return JSON.parse(end.slice(0, -commentEnd.length));
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return undefined;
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

  let latest: CanonicalChatMessage | undefined;
  for (let index = detail.messages.length - 1; index >= 0; index--) {
    const message = detail.messages[index];
    if (message?.role === "user" || message?.role === "assistant") {
      latest = message;
      break;
    }
  }
  if (latest?.role !== "assistant" || latest.state !== "committed" || latest.chatId !== record.chat.id) return;
  const run = detail.runs.find(candidate => candidate.id === latest.runId && candidate.turnId === latest.turnId);
  if (!run || run.status !== "completed" || run.context?.agent || run.context?.projectSetupDraft
    || detail.runs.some(candidate => candidate.turnId === run.turnId && candidate.attempt > run.attempt)) return;

  const suggestion = latest.parts.find(part => part.type === "follow_up_suggestion");
  if (suggestion) return { messageId: latest.id, text: suggestion.text };
}
