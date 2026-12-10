import type { CanonicalRewindChatRequest } from "@matrix-os/contracts";
import { boundedOperation } from "../bounded-operation.js";
import { ChatBusyError } from "./errors.js";
import type { ChatOwner } from "./records.js";
import type { ChatRewindRepository, ChatRewindResult } from "./rewind-repository.js";
import { Ws5UnavailableError } from "./ws5-route-errors.js";

/** The existing cancel path (`CanonicalChatOrchestrator.cancelRun`): it resolves once the run is recorded as aborted. */
export interface RewindExecution {
  cancelRun(owner: ChatOwner, chatId: string, runId: string): Promise<unknown>;
  holdQueuedDispatch(owner: ChatOwner, chatId: string): (() => void) | undefined;
}

export const REWIND_CANCEL_TIMEOUT_MS = 20_000;

/** Stop the confirmed run outside the transaction before attempting the revision-checked rewind. */
export async function rewindAfterStoppingRun(
  deps: { rewinds: Pick<ChatRewindRepository, "runToCancel" | "rewind">; execution?: RewindExecution; timeoutMs?: number },
  owner: ChatOwner,
  chatId: string,
  request: CanonicalRewindChatRequest,
): Promise<ChatRewindResult> {
  const { execution, rewinds } = deps;
  let releaseQueue: (() => void) | undefined;
  if (execution && request.cancelRunId) {
    releaseQueue = execution.holdQueuedDispatch(owner, chatId);
    if (!releaseQueue) throw new Ws5UnavailableError("queue hold unavailable");
  }
  try {
    const runId = await rewinds.runToCancel(owner, chatId, request);
    if (runId) {
      if (!execution) throw new Ws5UnavailableError("run cancellation missing");
      try {
        await boundedOperation(() => execution.cancelRun(owner, chatId, runId), deps.timeoutMs ?? REWIND_CANCEL_TIMEOUT_MS);
      } catch (error: unknown) {
        console.warn("[chat/branching] Run did not stop before rewind:", error instanceof Error ? error.name : "UnknownError");
        throw new ChatBusyError(chatId, runId);
      }
    }
    return await rewinds.rewind(owner, chatId, request);
  } finally {
    releaseQueue?.();
  }
}
