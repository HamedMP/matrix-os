import type { CanonicalChatProviderAdapter, ChatResumeSettings } from "./provider-adapter.js";
import type { ChatOwner } from "./records.js";
import type { ChatRepository } from "./repository.js";
import type { GoogleModelHistoryReader } from "../google-data/runtime/model-history-reader.js";

type ChatResumeInput = ChatResumeSettings & {
  repository: Pick<ChatRepository, "getLatestAdapterStateForChat">;
  owner: ChatOwner;
  chatId: string;
  instanceId: string;
  adapter: CanonicalChatProviderAdapter;
  executionRootFingerprint: string | null;
  mode: "follow_up" | "retry";
  modelHistory?: GoogleModelHistoryReader;
  signal?: AbortSignal;
};

/**
 * A native session to resume and the run whose checkpoint it came from. The receiving run inherits that run's
 * private-memory provenance when it is admitted or claimed (`inheritResumedSessionPrivacy`).
 */
export interface ChatResumeCheckpoint { state: unknown; sourceRunId: string }

/** Shared policy for immediate follow-ups, durable queued turns, and Retry. */
export async function loadChatResumeCheckpoint(input: ChatResumeInput): Promise<ChatResumeCheckpoint | undefined> {
  if (input.modelHistory) {
    const { modelHistory, ...rest } = input;
    const admitted = { ...rest, owner: structuredClone(input.owner) };
    return modelHistory.read({ owner: admitted.owner, chatId: admitted.chatId, adapter: admitted.adapter, signal: admitted.signal,
      read: repository => loadChatResumeCheckpoint({ ...admitted, repository }) });
  }
  if (!input.adapter.resume) return undefined;
  const previous = await input.repository.getLatestAdapterStateForChat(input.owner, {
    chatId: input.chatId,
    driverKind: input.adapter.driverKind,
    instanceId: input.instanceId,
    schemaVersion: input.adapter.stateSchemaVersion,
    executionRootFingerprint: input.executionRootFingerprint,
    includeInterrupted: input.mode === "follow_up",
  });
  // Compatibility is filtered in SQL before choosing the newest checkpoint.
  if (!previous) return undefined;
  const parsed = input.adapter.parseState(previous.state);
  const state = input.adapter.selectResumeCheckpoint
    ? input.adapter.selectResumeCheckpoint({ owner: input.owner, chatId: input.chatId, state: parsed,
      settings: input, previousSettings: previous.settings })
    : parsed;
  return state === undefined ? undefined : { state, sourceRunId: previous.runId };
}

export async function loadChatResumeState(input: ChatResumeInput): Promise<unknown> {
  return (await loadChatResumeCheckpoint(input))?.state;
}
