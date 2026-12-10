import { useEffect, useRef, type ReactNode } from "react";
import { isMacPlatform } from "../studio/primitives/primitive-model.js";
import { isApproveShortcut } from "./chat-approval-dock.js";
import { ChatPlanCard } from "./ChatPlanCard.js";
import { parsePlanReply } from "./plan-reply.js";

export interface ChatPlanReplyProps {
  /** The Plan reply's markdown: its heading and numbered list become the card's title and steps. */
  markdown: string;
  /** The host's rendered reply, shown when the reply is not a plan list. */
  body: ReactNode;
  onApprove: () => void;
  approveDisabledReason?: string;
  onEdit?: () => void;
  onKeepPlanning?: () => void;
}

/**
 * Figma 83.5: the latest completed Plan run's reply as the Plan card. Both hosts mount it in place of that reply's body
 * in Studio. ⌘↵ (Ctrl+↵) approves while focus is inside the card; the composer's own ⌘↵ stays with PlanModeControl
 * and the approval dock. No harness reports an estimate yet, so none is shown.
 */
export function ChatPlanReply({ markdown, body, onApprove, approveDisabledReason, onEdit, onKeepPlanning }: ChatPlanReplyProps) {
  const plan = parsePlanReply(markdown);
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef({ onApprove, approveDisabledReason });
  useEffect(() => { latest.current = { onApprove, approveDisabledReason }; });
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || !isApproveShortcut(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!latest.current.approveDisabledReason) latest.current.onApprove();
    };
    element.addEventListener("keydown", onKeyDown);
    return () => element.removeEventListener("keydown", onKeyDown);
  }, []);
  return (
    <div ref={ref} data-chat-plan-reply="">
      <ChatPlanCard {...(plan.title ? { title: plan.title } : {})} {...(plan.steps ? { steps: plan.steps } : { body })}
        onApprove={onApprove} approveShortcut={isMacPlatform() ? "⌘↩" : "Ctrl+↩"}
        {...(approveDisabledReason ? { approveDisabledReason } : {})}
        {...(onEdit ? { onEdit } : {})} {...(onKeepPlanning ? { onKeepPlanning } : {})} />
    </div>
  );
}
