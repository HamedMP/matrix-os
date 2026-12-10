import { useCallback, type RefObject } from "react";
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
 * (`planAwaitingApproval`, from the run) and no run is active. Undefined otherwise. The composer is the textarea
 * under `rootRef`.
 */
export function useWebPlanReply(input: {
  enabled: boolean;
  messages: readonly ChatMessage[];
  draft: string;
  approve(): void;
  setDraft(text: string): void;
  rootRef: RefObject<HTMLElement | null>;
}): WebPlanReply | undefined {
  const { rootRef, setDraft } = input;
  const focusComposer = useCallback(() => {
    rootRef.current?.querySelector<HTMLTextAreaElement>("[data-slot=chat-composer] textarea")?.focus();
  }, [rootRef]);
  if (!input.enabled) return undefined;
  const latest = input.messages.findLast((message) => !message.tool && (message.role === "user" || message.role === "assistant"));
  if (latest?.role !== "assistant") return undefined;
  return {
    messageId: latest.id,
    onApprove: input.approve,
    ...(input.draft.trim() ? { approveDisabledReason: PLAN_DRAFT_BLOCKS_APPROVE } : {}),
    onEdit: (text) => { setDraft(text); focusComposer(); },
    onKeepPlanning: focusComposer,
  };
}
