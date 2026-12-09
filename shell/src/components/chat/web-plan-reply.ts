import type { ChatMessage } from "@/lib/chat";

/** The Plan card on the Web transcript (Figma 83.5): which reply it replaces and what its actions do. */
export interface WebPlanReply {
  messageId: string;
  onApprove(): void;
  approveDisabledReason?: string;
  onEdit(text: string): void;
  onKeepPlanning(): void;
}

/** Same copy as the composer's Approve plan title. */
export const PLAN_DRAFT_BLOCKS_APPROVE = "Send or clear your draft first";

/**
 * The Plan card for a Studio Chat: on the newest reply while it is a completed Plan run's reply waiting for approval
 * (`planAwaitingApproval`, from the run) and no run is active. Undefined otherwise.
 */
export function webPlanReply(input: {
  enabled: boolean;
  messages: readonly ChatMessage[];
  draft: string;
  approve(): void;
  setDraft(text: string): void;
  focusComposer(): void;
}): WebPlanReply | undefined {
  if (!input.enabled) return undefined;
  const latest = input.messages.findLast((message) => !message.tool && (message.role === "user" || message.role === "assistant"));
  if (latest?.role !== "assistant") return undefined;
  return {
    messageId: latest.id,
    onApprove: input.approve,
    ...(input.draft.trim() ? { approveDisabledReason: PLAN_DRAFT_BLOCKS_APPROVE } : {}),
    onEdit: (text) => { input.setDraft(text); input.focusComposer(); },
    onKeepPlanning: input.focusComposer,
  };
}
