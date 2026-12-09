import { ArrowTurnBackwardIcon, BubbleChatQuestionIcon, GitForkIcon, Reply } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ReactNode } from "react";
import { Tooltip } from "../Tooltip.js";
import { DANGER_TEXT_COLOR } from "../status-text.js";

export interface MessageActionBarProps {
  /** Present only when `chats.fork` is available; absent hides the button. */
  onFork?: () => void;
  onRewind?: () => void;
  onReply?: () => void;
  /** 5.12 "Fork side chat": ask on the side, reading the chat only up to this message. */
  onAskSide?: () => void;
  /** The host's own Copy control, kept last (34.12 order: Fork · Rewind · Reply · Copy). */
  copy?: ReactNode;
  busy?: "fork" | "rewind" | null;
  /** An allowlisted failure sentence for this message's last action. */
  error?: string | null;
  label?: string;
}

function ActionButton({ label, text = label, shortcut, icon, onClick, busy }: {
  label: string; text?: string; shortcut?: string; icon: typeof GitForkIcon; onClick: () => void; busy: boolean;
}) {
  return (
    <Tooltip content={shortcut ? `${label} · ${shortcut}` : label}>
      <button
        type="button"
        aria-label={label}
        aria-busy={busy || undefined}
        disabled={busy}
        onClick={onClick}
        className="message-action-btn inline-flex size-7 items-center justify-center rounded-md hover:bg-[var(--surface-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] disabled:opacity-50 text-[var(--text-secondary)]"
      >
        <HugeiconsIcon icon={icon} size={15} strokeWidth={1.8} aria-hidden="true" />
        {/* Shown only in Studio (chat-transcript.css), where 34.12 labels every action. */}
        <span className="message-action-label" aria-hidden="true">{text}</span>
      </button>
    </Tooltip>
  );
}

/**
 * 34.12 message action bar (3148:94694). The host reveals it on hover or focus with opacity in reserved space,
 * so showing it never shifts the transcript.
 */
export function MessageActionBar({ onFork, onRewind, onReply, onAskSide, copy, busy = null, error = null, label = "Message actions" }: MessageActionBarProps) {
  if (!onFork && !onRewind && !onReply && !onAskSide && !copy) return null;
  return (
    <div role="toolbar" aria-label={label} className="inline-flex items-center gap-0.5" data-testid="message-action-bar">
      {onFork ? <ActionButton label="Fork" icon={GitForkIcon} onClick={onFork} busy={busy === "fork"} /> : null}
      {onRewind ? <ActionButton label="Rewind" shortcut="⌘⌫" icon={ArrowTurnBackwardIcon} onClick={onRewind} busy={busy === "rewind"} /> : null}
      {onReply ? <ActionButton label="Reply" icon={Reply} onClick={onReply} busy={false} /> : null}
      {onAskSide ? <ActionButton label="Ask on the side" text="Side chat" shortcut="⌘⇧F" icon={BubbleChatQuestionIcon} onClick={onAskSide} busy={false} /> : null}
      {copy}
      {error ? <span role="alert" className="ml-1 text-xs" style={{ color: DANGER_TEXT_COLOR }}>{error}</span> : null}
    </div>
  );
}
