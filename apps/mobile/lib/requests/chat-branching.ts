import { CanonicalChatIdSchema } from "@matrix-os/contracts";
import {
  MobileChatRewindStateSchema,
  MobileForkChatResponseSchema,
  MobileRewindChatResponseSchema,
  branchingErrorText,
  type MobileChatRewind,
} from "@matrix-os/contracts/mobile";
import type { z } from "zod/v4";

import { gatewayRequestUrl } from "./answers";
import { fetchAuthenticatedResponse, type RequestToken } from "./http";

// The computer's reviewed refusals come back with these; their text is shown.
const REFUSED = [409, 413];

type BranchAction = "fork" | "rewind" | "undo";

function chatPath(chatId: string, suffix: string): string | null {
  const chat = CanonicalChatIdSchema.safeParse(chatId);
  return chat.success ? `/api/chats/${encodeURIComponent(chat.data)}${suffix}` : null;
}

async function send<T>(
  token: RequestToken,
  gatewayUrl: string,
  path: string | null,
  action: BranchAction,
  schema: z.ZodType<T>,
  body?: unknown,
): Promise<T> {
  const url = path ? gatewayRequestUrl(gatewayUrl, path) : null;
  if (!url) throw new Error(branchingErrorText(null, action));
  // A throw inside `read` would be replaced by the generic line, so a refusal comes back as a value.
  const result = await fetchAuthenticatedResponse({
    url,
    token,
    errorMessage: branchingErrorText(null, action),
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    expectedStatuses: REFUSED,
  }, async (response): Promise<{ refused: string } | { data: T }> => {
    const json: unknown = await response.json();
    return response.ok ? { data: schema.parse(json) } : { refused: branchingErrorText(json, action) };
  });
  if ("refused" in result) throw new Error(result.refused);
  return result.data;
}

/** `POST /api/chats/:id/fork`: a new chat with this one's messages through `throughMessageId`. */
export function forkChat(token: RequestToken, gatewayUrl: string, chatId: string, input: { clientRequestId: string; throughMessageId: string }) {
  return send(token, gatewayUrl, chatPath(chatId, "/fork"), "fork", MobileForkChatResponseSchema, input);
}

/** `POST /api/chats/:id/rewind`: hides the messages after `throughMessageId` (files are not restored on phones). */
export function rewindChat(
  token: RequestToken,
  gatewayUrl: string,
  chatId: string,
  input: { clientRequestId: string; baseRevision: number; throughMessageId: string },
) {
  return send(token, gatewayUrl, chatPath(chatId, "/rewind"), "rewind", MobileRewindChatResponseSchema, { ...input, restoreFiles: false });
}

/** `POST /api/chats/:id/rewinds/:rewindId/undo`: brings the hidden messages back. */
export function undoRewind(token: RequestToken, gatewayUrl: string, chatId: string, rewind: Pick<MobileChatRewind, "id">, baseRevision: number) {
  return send(token, gatewayUrl, chatPath(chatId, `/rewinds/${encodeURIComponent(rewind.id)}/undo`), "undo", MobileRewindChatResponseSchema, { baseRevision });
}

/** `GET /api/chats/:id/rewinds/latest`: the rewind whose Undo a reload still offers. */
export async function latestRewind(token: RequestToken, gatewayUrl: string, chatId: string): Promise<MobileChatRewind | null> {
  return (await send(token, gatewayUrl, chatPath(chatId, "/rewinds/latest"), "undo", MobileChatRewindStateSchema)).latest;
}
