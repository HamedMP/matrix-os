import { CircleAlert } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useState, type ReactNode } from "react";

export interface ChatNoticeCardAction { key: string; label: string }

/**
 * Transcript notice shared by Web and Electron Desktop Chat: title, body and
 * fixed-label actions. A failed action leaves the notice in place.
 */
export function ChatNoticeCard({ label, failed, children, actions = [], onAction }: {
  label: string;
  failed: boolean;
  children: ReactNode;
  actions?: readonly ChatNoticeCardAction[];
  onAction?: (key: string) => Promise<void> | void;
}) {
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [actionFailed, setActionFailed] = useState(false);
  const visibleActions = onAction ? actions : [];
  const perform = async (key: string) => {
    if (!onAction || pendingAction) return;
    setPendingAction(key);
    setActionFailed(false);
    try {
      await onAction(key);
    } catch (error: unknown) {
      console.warn("[chat] notice action failed:", error instanceof Error ? error.name : "UnknownError");
      setActionFailed(true);
    } finally {
      setPendingAction(null);
    }
  };
  // One DOM, two layouts (packages/ui/src/studio/primitives/chat-transcript.css): the classic card, or Studio's
  // Figma 3b.5 Error banner (one tinted row: icon, sentence, actions on the right; the title stays the label).
  return (
    <div role="status" aria-label={label} className="st-chat-notice" data-failed={failed ? "true" : undefined}>
      {failed ? <HugeiconsIcon icon={CircleAlert} size={16} strokeWidth={1.5} aria-hidden className="st-chat-notice-icon" /> : null}
      <div className="st-chat-notice-body">
        <p className="st-chat-notice-title">{label}</p>
        <div className="st-chat-notice-message">{children}</div>
        {actionFailed ? <p role="alert" className="st-chat-notice-alert">The action failed. Try again.</p> : null}
      </div>
      {visibleActions.length > 0 ? (
        <div className="st-chat-notice-actions">
          {visibleActions.map((action) => (
            <button key={action.key} type="button" aria-label={`${action.label} ${label}`} disabled={pendingAction !== null}
              className="st-chat-notice-btn" onClick={() => void perform(action.key)}>
              {action.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
