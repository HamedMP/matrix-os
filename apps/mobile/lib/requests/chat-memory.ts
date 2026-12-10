import { CanonicalChatIdSchema } from "@matrix-os/contracts";
import { CHAT_MEMORY_SWITCH_FAILED, MobileChatLearningSchema, type MobileChatLearning } from "@matrix-os/contracts/mobile";
import { z } from "zod/v4";

import { gatewayRequestUrl } from "./answers";
import { fetchAuthenticatedJson, type RequestToken } from "./http";

const READ_FAILED = "Memory unavailable. Try again.";
const SetAnswerSchema = z.object({ learning: z.enum(["on", "off"]), revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) });

function learningUrl(gatewayUrl: string, chatId: string): string | null {
  const chat = CanonicalChatIdSchema.safeParse(chatId);
  return chat.success ? gatewayRequestUrl(gatewayUrl, `/api/chats/${encodeURIComponent(chat.data)}/memory-learning`) : null;
}

/** `GET /api/chats/:id/memory-learning`: whether this chat saves what Matrix learns, and if it is shared. */
export async function readChatLearning(token: RequestToken, gatewayUrl: string, chatId: string): Promise<MobileChatLearning> {
  const url = learningUrl(gatewayUrl, chatId);
  if (!url) throw new Error(READ_FAILED);
  return fetchAuthenticatedJson({ url, token, schema: MobileChatLearningSchema, errorMessage: READ_FAILED });
}

/**
 * `PATCH /api/chats/:id/memory-learning` against the switch's own revision.
 * A later choice made elsewhere is refused (409), never overwritten.
 */
export async function setChatLearning(
  token: RequestToken,
  gatewayUrl: string,
  chatId: string,
  learning: "on" | "off",
  baseRevision: number,
): Promise<{ learning: "on" | "off"; revision: number }> {
  const url = learningUrl(gatewayUrl, chatId);
  if (!url) throw new Error(CHAT_MEMORY_SWITCH_FAILED);
  return fetchAuthenticatedJson({
    url,
    token,
    schema: SetAnswerSchema,
    errorMessage: CHAT_MEMORY_SWITCH_FAILED,
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ learning, baseRevision }),
  });
}
