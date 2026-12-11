import { CanonicalChatIdSchema, CanonicalChatRunIdSchema } from "@matrix-os/contracts";
import { StudioSourceControlDiffSchema, type StudioSourceControlDiff } from "@matrix-os/contracts/studio";
import { z } from "zod/v4";

export interface ChatApprovalDiffRef {
  chatId: string;
  runId: string;
  approvalId: string;
}

export type ReadChatApprovalDiff = (ref: ChatApprovalDiffRef, signal: AbortSignal) => Promise<StudioSourceControlDiff>;

const ApprovalId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);

/** Read through the Chat's existing selected-computer transport. */
export async function readChatApprovalDiff(
  request: (path: string, signal: AbortSignal) => Promise<unknown>, ref: ChatApprovalDiffRef, signal: AbortSignal,
): Promise<StudioSourceControlDiff> {
  const chatId = encodeURIComponent(CanonicalChatIdSchema.parse(ref.chatId));
  const runId = encodeURIComponent(CanonicalChatRunIdSchema.parse(ref.runId));
  const approvalId = encodeURIComponent(ApprovalId.parse(ref.approvalId));
  const response = await request(`/api/chats/${chatId}/runs/${runId}/approvals/${approvalId}/diff`, signal);
  return StudioSourceControlDiffSchema.parse(response);
}
