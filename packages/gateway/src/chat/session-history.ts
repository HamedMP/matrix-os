import { ChatRunContextSchema, type CanonicalChatMessage, type ChatRunContext } from "@matrix-os/contracts";
import { ChatAgentContextError, transcript } from "./agent-context.js";
import type { ChatOwner } from "./records.js";
import type { ChatRepository } from "./repository.js";
import { MATRIX_BOT_INSTANCE_ID } from "../bots/selection.js";
import { SESSION_HISTORY_BYTE_LIMIT, SESSION_HISTORY_MESSAGE_LIMIT } from "./session-history-limits.js";
import type { GoogleModelHistoryReader } from "../google-data/runtime/model-history-reader.js";

export { SESSION_HISTORY_MESSAGE_LIMIT } from "./session-history-limits.js";

/** History is reference text only: old tools, attachments and grants are never remounted. */
export function withChatSessionHistory(input: {
  chatId: string; title: string; throughSeq: number; requestHash: string;
  messages: CanonicalChatMessage[]; truncated: boolean; context?: ChatRunContext;
}): ChatRunContext {
  const history = transcript(input.messages.filter(message => message.seq <= input.throughSeq), SESSION_HISTORY_BYTE_LIMIT);
  return ChatRunContextSchema.parse({
    version: 1, requestHash: input.requestHash, chats: [], ...input.context,
    history: { chatId: input.chatId, title: input.title, throughSeq: input.throughSeq,
      ...history, truncated: input.truncated || history.truncated },
  });
}

/** A native continuation already has its canonical prefix; replay only on fresh starts. */
export function contextForChatSession(context: ChatRunContext | undefined, resumeState: unknown): ChatRunContext | undefined {
  if (resumeState === undefined || !context?.history || context.agent) return context;
  const rest = { ...context };
  delete rest.history;
  return rest;
}

/** Read the owner-scoped, immutable prefix before the admitted Turn, including on Retry. */
export async function prepareChatSessionContext(input: {
  repository: Pick<ChatRepository, "getDetailPage">; owner: ChatOwner; chatId: string;
  throughSeq: number; requestHash: string; instanceId: string;
  resumeState: unknown; context?: ChatRunContext;
  /** Trusted host installation; the actual registered adapter identity is required for Google history. */
  modelHistory?: GoogleModelHistoryReader; adapter?: unknown; signal?: AbortSignal;
}): Promise<ChatRunContext | undefined> {
  if (input.modelHistory) {
    const { modelHistory, ...rest } = input;
    const admitted = { ...rest, owner: structuredClone(input.owner),
      ...(input.context ? { context: structuredClone(input.context) } : {}) };
    return modelHistory.read({ owner: admitted.owner, chatId: admitted.chatId, adapter: admitted.adapter, signal: admitted.signal,
      read: repository => prepareChatSessionContext({ ...admitted, repository }) });
  }
  const context = contextForChatSession(input.context, input.resumeState);
  // Managed Pi resumes the setup Chat's own tool conversation, including preferred replies.
  if (context?.botCreation || input.resumeState !== undefined || input.instanceId === MATRIX_BOT_INSTANCE_ID || input.throughSeq === 0) return context;
  // Retry preserves the original admitted history, not replies from its failed attempt.
  if (context?.history && context.history.throughSeq === input.throughSeq) return context;
  const detail = await input.repository.getDetailPage(input.owner, input.chatId, {
    beforeSeq: input.throughSeq + 1, limit: SESSION_HISTORY_MESSAGE_LIMIT,
  });
  if (!detail || detail.record.chat.lifecycle !== "active" || detail.record.chat.collaboration) {
    throw new ChatAgentContextError("context_unavailable");
  }
  return withChatSessionHistory({
    chatId: input.chatId, title: detail.record.chat.title, throughSeq: input.throughSeq,
    requestHash: input.requestHash, messages: detail.messages,
    truncated: detail.nextBeforeSeq !== undefined, ...(context ? { context } : {}),
  });
}
