import type { CanonicalRewindChatRequest } from "@matrix-os/contracts";
import { boundedOperation } from "../bounded-operation.js";
import type { ChatOwner } from "./records.js";
import type { ChatRewindRepository } from "./rewind-repository.js";
import { Ws5UnavailableError } from "./ws5-route-errors.js";

/** The existing cancel path (`CanonicalChatOrchestrator.cancelRun`): it resolves once the run is recorded as aborted. */
export type RewindRunCanceller = (owner: ChatOwner, chatId: string, runId: string) => Promise<unknown>;

export const REWIND_CANCEL_TIMEOUT_MS = 20_000;

/**
 * R2 "Stop and rewind": cancels the chat's active runs before the rewind, outside any transaction and with a bounded
 * wait. It returns the request the rewind transaction should apply. A cancel that fails or is too slow is only
 * logged: the rewind transaction re-checks under the chat lock and answers 409 `chat_busy` while a run is active.
 */
export async function cancelActiveRunsForRewind(
  deps: { rewinds: Pick<ChatRewindRepository, "runsToCancel" | "currentRevision">; cancelRun?: RewindRunCanceller; timeoutMs?: number },
  owner: ChatOwner,
  chatId: string,
  request: CanonicalRewindChatRequest,
): Promise<CanonicalRewindChatRequest> {
  if (!request.cancelActiveRun) return request;
  const runIds = await deps.rewinds.runsToCancel(owner, chatId, request.clientRequestId);
  if (runIds.length === 0) return request;
  const cancelRun = deps.cancelRun;
  if (!cancelRun) throw new Ws5UnavailableError("run cancellation missing");
  try {
    await boundedOperation(async () => {
      for (const runId of runIds) await cancelRun(owner, chatId, runId);
    }, deps.timeoutMs ?? REWIND_CANCEL_TIMEOUT_MS);
  } catch (error: unknown) {
    console.warn("[chat/branching] Run did not stop before rewind:", error instanceof Error ? error.name : "UnknownError");
  }
  // The cancel moved the revision the client read; the person confirmed rewinding the chat as the cancel leaves it.
  return { ...request, baseRevision: await deps.rewinds.currentRevision(owner, chatId) };
}
