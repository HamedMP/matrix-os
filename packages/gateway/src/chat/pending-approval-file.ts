import type { PendingApprovalFileTarget } from "./approval-diff-routes.js";
import type { CanonicalChatProviderAdapter } from "./provider-adapter.js";
import type { ChatOwner } from "./records.js";
import type { ChatRepository } from "./repository.js";

interface ApprovalRun {
  owner: ChatOwner;
  chatId: string;
  turnId: string;
  controller: Pick<AbortController, "signal">;
  sharedScopeId?: string;
  adapter: CanonicalChatProviderAdapter;
}

function ownsActiveApprovalRun(active: ApprovalRun | undefined, owner: ChatOwner, chatId: string): active is ApprovalRun {
  return Boolean(active && !active.controller.signal.aborted && !active.sharedScopeId && active.chatId === chatId
    && owner.type === "personal" && active.owner.type === owner.type && active.owner.ownerId === owner.ownerId);
}

/** Navigation has already verified the pending approval in the current owner-scoped snapshot. */
export function countActiveApprovalFile(active: ApprovalRun | undefined, owner: ChatOwner,
  refs: { chatId: string; runId: string; approvalId: string }): 1 | undefined {
  if (!ownsActiveApprovalRun(active, owner, refs.chatId)) return undefined;
  return active.adapter.readPendingApprovalFile?.({ owner, ...refs }) ? 1 : undefined;
}

export async function readPendingApprovalFileTarget(options: {
  owner: ChatOwner;
  refs: { chatId: string; runId: string; approvalId: string };
  activeRun(): ApprovalRun | undefined;
  repository: Pick<ChatRepository, "getPendingApproval" | "getTurnRunContext">;
}): Promise<PendingApprovalFileTarget | null> {
  const { owner, refs, repository } = options;
  const active = options.activeRun();
  if (!ownsActiveApprovalRun(active, owner, refs.chatId)) return null;
  const [context, pending] = await Promise.all([
    repository.getTurnRunContext(owner, refs.chatId, active.turnId),
    repository.getPendingApproval(owner, refs),
  ]);
  if (!context || context.chat.chat.lifecycle !== "active" || context.chat.chat.collaboration || !pending || pending.browserApproval
    || context.latestRun.id !== refs.runId || !context.latestRun.executionRoot || !context.latestRun.executionRootFingerprint
    || active.controller.signal.aborted || options.activeRun() !== active) return null;
  const filePath = active.adapter.readPendingApprovalFile?.({ owner, ...refs });
  return filePath ? { filePath, runSignal: active.controller.signal,
    provenance: { ref: context.latestRun.executionRoot, fingerprint: context.latestRun.executionRootFingerprint } } : null;
}
