import { Copy01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { formatWorkDuration } from "../studio/primitives/WorkSteps.js";

export interface ChatReplyMetaProps {
  /** The run's model label, e.g. "Opus 5". */
  model?: string;
  /** How long the run took, started to completed. */
  durationMs?: number;
  /** Copies the reply; the copy icon shows only when the host passes it. */
  onCopy?: () => void;
}

/**
 * Figma 34.12 / 3b.3 reply meta row under a finished answer: copy icon, then "<model> · <duration>".
 * Shows only the parts that are known; renders nothing when neither is. Data comes from the host (WS-5).
 */
export function ChatReplyMeta({ model, durationMs, onCopy }: ChatReplyMetaProps) {
  const duration = durationMs !== undefined && Number.isFinite(durationMs) && durationMs >= 0 ? formatWorkDuration(durationMs) : undefined;
  const text = [model?.trim() || undefined, duration].filter(Boolean).join(" · ");
  if (!text) return null;
  return (
    <div className="st-reply-meta mt-1.5 inline-flex items-center gap-2 text-xs tabular-nums text-[var(--text-tertiary)]" data-chat-reply-meta="">
      {onCopy ? (
        <button type="button" className="st-reply-meta-copy inline-flex size-5 items-center justify-center rounded hover:bg-[var(--surface-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]" aria-label="Copy reply" onClick={onCopy}>
          <HugeiconsIcon icon={Copy01Icon} size={14} strokeWidth={1.8} aria-hidden="true" />
        </button>
      ) : null}
      <span>{text}</span>
    </div>
  );
}
