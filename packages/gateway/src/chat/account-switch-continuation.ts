import type { CanonicalCreateChatTurnRequest } from "@matrix-os/contracts";
import type { RequestPrincipal } from "../request-principal.js";
import { CanonicalChatOrchestrationError, safeError } from "./orchestration-input.js";
import type { ChatOwner } from "./records.js";

/**
 * Process-private admission authority for one 5.5 continuation turn. Only the Chat
 * account-switch executor holds the symbol; no HTTP route can construct the grant.
 * The grant names exactly one owner, fork Chat, request id, account and the source
 * modes, so it can admit one continuation turn and nothing else.
 */
export const ACCOUNT_SWITCH_CONTINUATION = Symbol("account-switch-continuation");

export interface AccountSwitchContinuationGrant {
  ownerId: string;
  chatId: string;
  clientRequestId: string;
  /** The account the destination route must still prove when the turn is admitted. */
  accountRef: string;
  claudeProfileGeneration?: number;
  interactionMode: string;
  permissionMode: string;
}

/** Server-internal and never interactive: `isInteractiveOwnerPrincipal` rejects this source. */
export function accountSwitchPrincipal(owner: ChatOwner): RequestPrincipal {
  return { userId: owner.ownerId, source: "configured-container" };
}

/** Refuses (before any write) a continuation turn that leaves its grant's bounds. */
export function assertAccountSwitchContinuation(grant: AccountSwitchContinuationGrant, admission: {
  principal: RequestPrincipal; owner: ChatOwner; chatId: string; input: CanonicalCreateChatTurnRequest;
  accountRef: string | null; claudeProfileGeneration: number | null;
}): void {
  const { principal, owner, chatId, input } = admission;
  if (owner.type !== "personal" || owner.ownerId !== grant.ownerId || principal.userId !== grant.ownerId
    || principal.source !== "configured-container" || chatId !== grant.chatId || input.clientRequestId !== grant.clientRequestId
    || input.interactionMode !== grant.interactionMode || input.permissionMode !== grant.permissionMode
    || input.routineCreation !== undefined || input.replyTo !== undefined) {
    throw new CanonicalChatOrchestrationError(safeError("authorization_failed", "This continuation is unavailable."), 400);
  }
  // The owner may have changed the route since the executor checked it: never run on another account.
  if (admission.accountRef !== grant.accountRef
    || (grant.claudeProfileGeneration !== undefined && admission.claudeProfileGeneration !== grant.claudeProfileGeneration)) {
    throw new CanonicalChatOrchestrationError(
      safeError("provider_unavailable", "The selected account is no longer available for this continuation."), 409);
  }
}
