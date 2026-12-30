import {
  BotDirectChatResponseSchema,
  CanonicalChatApiCursorSchema,
  CanonicalChatIdSchema,
  CanonicalChatListResponseSchema,
  CanonicalChatRecordSchema,
  CanonicalChatRequestIdSchema,
  CanonicalDeleteArchivedChatRequestSchema,
  CanonicalUpdateChatLifecycleRequestSchema,
  CanonicalUpdateChatReadStateRequestSchema,
  CanonicalUpdateChatTitleRequestSchema,
  CanonicalUpdateChatUserStateRequestSchema,
  type CanonicalChatListResponse,
  type CanonicalChatRecord,
  type CanonicalUpdateChatReadStateRequest,
} from "@matrix-os/contracts";
import { z } from "zod/v4";

import { fetchAuthenticatedAnswer, gatewayRequestUrl, type RequestAnswer } from "./answers";
import { AuthenticatedRequestError, fetchAuthenticatedJson, type RequestToken } from "./http";

const ARCHIVED_CHATS_ERROR = "Archived chats could not be loaded. Try again.";
const ARCHIVED_PAGE_SIZE = 50;
const SEARCH_QUERY_MAX = 200;
// Without these the gateway leaves out the read state, and the title version
// and archive date.
const READ_STATE = { readStateVersion: "1" };
const METADATA_HEADERS = { "X-Matrix-Chat-Metadata": "1" };
const REFUSAL_STATUSES = [404, 409];

/**
 * - `agent`: the chat is an agent's own, which has to keep it.
 * - `busy`: a run is active, so the chat can be neither archived nor deleted.
 * - `conflict`: the chat changed since it was read.
 * - `not_found`: the person has no such chat; it was deleted elsewhere.
 * - `offline`: no usable answer came back, so whether it was done is not known.
 * - `unavailable`: anything else.
 */
export type ChatChangeFailure = "agent" | "busy" | "conflict" | "not_found" | "offline" | "unavailable";

/**
 * Why a change to a chat was not made. Never carries the server's words.
 * `current` is the chat as it is now, when it changed in a way the person has to see.
 */
export class ChatChangeError extends Error {
  constructor(readonly reason: ChatChangeFailure, readonly current?: CanonicalChatRecord) {
    super(`Chat change failed: ${reason}`);
    this.name = "ChatChangeError";
  }
}

const DeletionSchema = z.object({ chatId: CanonicalChatIdSchema, deletedAt: z.string().max(64) });
const ChatAgentAnswerSchema = BotDirectChatResponseSchema.transform((answer) => answer.agentId);
// Only the record is read, so nothing else in the detail can fail the read.
const ChatRecordAnswerSchema = z.object({ record: CanonicalChatRecordSchema }).transform((detail) => detail.record);

interface ChatRequest<T> {
  token: RequestToken;
  gatewayUrl: string;
  chatId: string;
  /** What follows the chat's own path, such as "/title". */
  path?: string;
  method: "GET" | "PATCH" | "DELETE";
  query?: Record<string, string>;
  /** The request as its contract parsed it. A request the contract does not take is never sent. */
  input: { success: true; data: unknown } | { success: false };
  schema: { parse(value: unknown): T };
}

async function requestChat<T>({ token, gatewayUrl, chatId, path = "", method, query, input, schema }: ChatRequest<T>): Promise<T> {
  const id = CanonicalChatIdSchema.safeParse(chatId);
  const url = id.success && input.success
    ? gatewayRequestUrl(gatewayUrl, `/api/chats/${encodeURIComponent(id.data)}${path}`, query)
    : null;
  if (!url || !input.success) throw new ChatChangeError("unavailable");
  let answer: RequestAnswer<T>;
  try {
    answer = await fetchAuthenticatedAnswer({
      url,
      token,
      schema,
      errorMessage: "Chat could not be changed.",
      refusalStatuses: REFUSAL_STATUSES,
      method,
      headers: method === "PATCH" ? { ...METADATA_HEADERS, "Content-Type": "application/json" } : METADATA_HEADERS,
      ...(method === "PATCH" ? { body: JSON.stringify(input.data) } : {}),
    });
  } catch (error: unknown) {
    const answered = error instanceof AuthenticatedRequestError && error.status !== undefined;
    throw new ChatChangeError(answered ? "unavailable" : "offline");
  }
  if (answer.ok) return answer.value;
  if (answer.status === 404) throw new ChatChangeError("not_found");
  throw new ChatChangeError(answer.code === "chat_busy" ? "busy" : "conflict");
}

const NO_INPUT = { success: true, data: undefined } as const;

/** The chat as the server has it now, with the versions a change to it has to name. */
export function fetchChatRecord(token: RequestToken, gatewayUrl: string, chatId: string): Promise<CanonicalChatRecord> {
  return requestChat({
    token, gatewayUrl, chatId, method: "GET", query: { limit: "1", ...READ_STATE }, input: NO_INPUT, schema: ChatRecordAnswerSchema,
  });
}

/** The agent whose own chat this is, or null for the person's. `not_found` on a computer from before agents. */
export function fetchChatAgent(token: RequestToken, gatewayUrl: string, chatId: string): Promise<string | null> {
  return requestChat({ token, gatewayUrl, chatId, path: "/bot", method: "GET", input: NO_INPUT, schema: ChatAgentAnswerSchema });
}

export function setChatPinned(token: RequestToken, gatewayUrl: string, chatId: string, pinned: boolean): Promise<CanonicalChatRecord> {
  return requestChat({
    token, gatewayUrl, chatId, path: "/user-state", method: "PATCH", query: READ_STATE,
    input: CanonicalUpdateChatUserStateRequestSchema.safeParse({ pinned }), schema: CanonicalChatRecordSchema,
  });
}

/** Refused as a conflict when the chat was renamed since `expectedTitleVersion`. */
export function setChatTitle(
  token: RequestToken,
  gatewayUrl: string,
  chatId: string,
  request: { title: string; expectedTitleVersion: number },
): Promise<CanonicalChatRecord> {
  return requestChat({
    token, gatewayUrl, chatId, path: "/title", method: "PATCH", query: READ_STATE,
    input: CanonicalUpdateChatTitleRequestSchema.safeParse(request), schema: CanonicalChatRecordSchema,
  });
}

/** A `mark_read` at an old version changes nothing and is answered with the chat as it is. */
export function setChatRead(
  token: RequestToken,
  gatewayUrl: string,
  chatId: string,
  request: CanonicalUpdateChatReadStateRequest,
): Promise<CanonicalChatRecord> {
  return requestChat({
    token, gatewayUrl, chatId, path: "/read-state", method: "PATCH", query: READ_STATE,
    input: CanonicalUpdateChatReadStateRequestSchema.safeParse(request), schema: CanonicalChatRecordSchema,
  });
}

/** Archives or restores a chat. Refused as a conflict when it changed since `baseRevision`. */
export function setChatLifecycle(
  token: RequestToken,
  gatewayUrl: string,
  chatId: string,
  request: { lifecycle: "active" | "archived"; baseRevision: number },
): Promise<CanonicalChatRecord> {
  return requestChat({
    token, gatewayUrl, chatId, path: "/lifecycle", method: "PATCH", query: READ_STATE,
    input: CanonicalUpdateChatLifecycleRequestSchema.safeParse(request), schema: CanonicalChatRecordSchema,
  });
}

/** Only this chat's own deletion counts as an answer. */
function deletionOf(chatId: string) {
  return DeletionSchema.refine((deletion) => deletion.chatId === chatId).transform(() => undefined);
}

/**
 * Deletes a chat and its messages for good. Generate `clientRequestId` once per
 * decision and keep it for a retry: the server answers a repeat with the first deletion.
 */
export function deleteChat(token: RequestToken, gatewayUrl: string, chatId: string, clientRequestId: string): Promise<undefined> {
  const input = CanonicalChatRequestIdSchema.safeParse(clientRequestId);
  return requestChat({
    token, gatewayUrl, chatId, method: "DELETE", query: { clientRequestId }, input, schema: deletionOf(chatId),
  });
}

/** Deletes an archived chat, refused as a conflict when it was restored or changed since `baseRevision`. */
export function deleteArchivedChat(
  token: RequestToken,
  gatewayUrl: string,
  chatId: string,
  request: { clientRequestId: string; baseRevision: number },
): Promise<undefined> {
  return requestChat({
    token, gatewayUrl, chatId, path: "/archived", method: "DELETE",
    query: { clientRequestId: request.clientRequestId, baseRevision: String(request.baseRevision) },
    input: CanonicalDeleteArchivedChatRequestSchema.safeParse(request), schema: deletionOf(chatId),
  });
}

export interface ArchivedChatsOptions {
  /** Only chats whose title or messages have these whole words. */
  query?: string;
  /** `nextCursor` of the page before this one; omit for the first page. */
  cursor?: string;
}

/** One page of the archived chats, latest archived first; of a search, latest changed first. */
export function fetchArchivedChats(
  token: RequestToken,
  gatewayUrl: string,
  { query = "", cursor }: ArchivedChatsOptions = {},
): Promise<CanonicalChatListResponse> {
  const text = query.trim().slice(0, SEARCH_QUERY_MAX).trim();
  const url = cursor === undefined || CanonicalChatApiCursorSchema.safeParse(cursor).success
    ? gatewayRequestUrl(gatewayUrl, text ? "/api/chats/search" : "/api/chats", {
      lifecycle: "archived",
      limit: String(ARCHIVED_PAGE_SIZE),
      ...READ_STATE,
      ...(text ? { query: text } : {}),
      ...(cursor === undefined ? {} : { cursor }),
    })
    : null;
  if (!url) return Promise.reject(new Error(ARCHIVED_CHATS_ERROR));
  return fetchAuthenticatedJson({
    url, token, schema: CanonicalChatListResponseSchema, errorMessage: ARCHIVED_CHATS_ERROR, headers: METADATA_HEADERS,
  });
}
