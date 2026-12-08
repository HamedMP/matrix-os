import type { CanonicalRewindChatRequest } from "@matrix-os/contracts";
import { boundedOperation } from "../bounded-operation.js";
import { ChatBusyError } from "./errors.js";
import type { ChatOwner } from "./records.js";
import type { ChatRewindRepository } from "./rewind-repository.js";
import { Ws5UnavailableError } from "./ws5-route-errors.js";

/** The existing cancel path (`CanonicalChatOrchestrator.cancelRun`): it resolves once the run is recorded as aborted. */
export type RewindRunCanceller = (owner: ChatOwner, chatId: string, runId: string) => Promise<unknown>;

export const REWIND_CANCEL_TIMEOUT_MS = 20_000;

/** Stop the confirmed run outside the transaction before attempting the revision-checked rewind. */
export async function cancelRunForRewind(
  deps: { rewinds: Pick<ChatRewindRepository, "runToCancel">; cancelRun?: RewindRunCanceller; timeoutMs?: number },
  owner: ChatOwner,
  chatId: string,
  request: CanonicalRewindChatRequest,
): Promise<void> {
  const runId = await deps.rewinds.runToCancel(owner, chatId, request);
  if (!runId) return;
  const cancelRun = deps.cancelRun;
  if (!cancelRun) throw new Ws5UnavailableError("run cancellation missing");
  try {
    await boundedOperation(() => cancelRun(owner, chatId, runId), deps.timeoutMs ?? REWIND_CANCEL_TIMEOUT_MS);
  } catch (error: unknown) {
    console.warn("[chat/branching] Run did not stop before rewind:", error instanceof Error ? error.name : "UnknownError");
    throw new ChatBusyError(chatId, runId);
  }
}
