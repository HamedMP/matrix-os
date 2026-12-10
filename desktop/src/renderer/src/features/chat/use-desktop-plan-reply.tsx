import { useState } from "react";
import { ChatPlanReply, planAwaitingApproval } from "@matrix-os/ui";
import type { ConversationPresentationCallbacks, ConversationTurnPresentation } from "../../components/conversation/presentation";
import { useDesktopStudioV2Chat } from "./use-desktop-studio-v2-chat";

/** Same copy as the composer's Approve plan title. */
const PLAN_DRAFT_BLOCKS_APPROVE = "Send or clear your draft first";

/**
 * Electron Desktop's Plan card (Figma 83.5): the latest completed Plan run's reply renders as ChatPlanReply in Studio.
 * Approve bumps `approveRequest`, which the composer's Plan mode turns into its own approval (same submission, the
 * same Act-mode switch after it settles), so there is one Approve path. Edit puts the plan in the composer and Keep
 * planning focuses it.
 */
export function useDesktopPlanReply(input: {
  detail: Parameters<typeof planAwaitingApproval>[0];
  turns: readonly ConversationTurnPresentation[];
  activeRun: boolean;
  inPlanMode?: boolean;
  draft: string;
  setDraft(text: string): void;
  focusComposer(): void;
}): { approveRequest: number; showModeNotice: boolean; callbacks: Pick<ConversationPresentationCallbacks, "renderPlanReply"> } {
  const studio = useDesktopStudioV2Chat() === true;
  const [approveRequest, setApproveRequest] = useState(0);
  const final = input.turns.at(-1)?.final;
  const reply = studio && !input.activeRun && planAwaitingApproval(input.detail) && final?.kind === "message" && final.role === "assistant"
    ? final : undefined;
  if (!reply) return { approveRequest, showModeNotice: studio && Boolean(input.inPlanMode), callbacks: {} };
  const { draft, setDraft, focusComposer } = input;
  return {
    approveRequest,
    showModeNotice: false,
    callbacks: {
      renderPlanReply: (message, body) => message.id !== reply.id ? null : (
        <ChatPlanReply markdown={message.markdown} body={body} onApprove={() => setApproveRequest((request) => request + 1)}
          {...(draft.trim() ? { approveDisabledReason: PLAN_DRAFT_BLOCKS_APPROVE } : {})}
          onEdit={() => { setDraft(message.markdown); focusComposer(); }} onKeepPlanning={focusComposer} />
      ),
    },
  };
}
