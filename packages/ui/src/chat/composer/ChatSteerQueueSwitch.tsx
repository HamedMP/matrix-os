import { useRef, type KeyboardEvent } from "react";
import { formatShortcut } from "../../studio/primitives/primitive-model.js";
import "./chat-steer-queue.css";

export type ChatFollowUpMode = "steer" | "queue";

export interface ChatSteerQueueSwitchProps {
  mode: ChatFollowUpMode;
  onModeChange: (mode: ChatFollowUpMode) => void;
  /** False when the run can't take same-run steering: Steer now is disabled and the reason shown. */
  steerAvailable: boolean;
  steerUnavailableReason?: string;
}

const CAPTION = "Steer: next tool step · Queue: after turn.";

/**
 * Figma 5.12 `3067:22234` (Mid-run controls): under the composer while a run is active, choose whether a follow-up
 * steers the run at its next tool step (⌘↵) or waits until the turn ends (↵). The row reads, as one line,
 * "Steer now ⌘↵ | Queue ↵ · Steer: next tool step · Queue: after turn." (keys from formatShortcut, so Ctrl forms off
 * macOS). Presentational: the host owns the mode, the keys and whether steering is possible (WS-5).
 */
export function ChatSteerQueueSwitch({ mode, onModeChange, steerAvailable, steerUnavailableReason }: ChatSteerQueueSwitchProps) {
  const refs = useRef<Record<ChatFollowUpMode, HTMLButtonElement | null>>({ steer: null, queue: null });
  const current: ChatFollowUpMode = steerAvailable ? mode : "queue";
  const reason = steerAvailable ? undefined : steerUnavailableReason ?? "This run can't be steered.";
  const pick = (next: ChatFollowUpMode) => {
    if (next === "steer" && !steerAvailable) return;
    if (next !== current) onModeChange(next);
    refs.current[next]?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    pick(current === "steer" ? "queue" : "steer");
  };
  const option = (value: ChatFollowUpMode, label: string, keys: string) => (
    <button ref={(node) => { refs.current[value] = node; }} type="button" role="radio" aria-checked={current === value}
      tabIndex={current === value ? 0 : -1} disabled={value === "steer" && !steerAvailable}
      title={value === "steer" ? reason : undefined} className="st-steer-option" data-mode={value}
      onClick={() => pick(value)} onKeyDown={onKeyDown}>
      {label}<span className="st-steer-keys" aria-hidden="true">{" "}{keys}</span>
    </button>
  );
  return (
    <div className="st-steer-switch">
      <div role="radiogroup" aria-label="When to send a follow-up" className="st-steer-segmented">
        {option("steer", "Steer now", formatShortcut("Mod+Enter"))}
        <span className="st-steer-divider" aria-hidden="true">{" | "}</span>
        {option("queue", "Queue", formatShortcut("Enter"))}
      </div>
      <span className="st-steer-divider" aria-hidden="true">{" · "}</span>
      <p className="st-steer-caption">{reason ? `${reason} Queue: after turn.` : CAPTION}</p>
    </div>
  );
}
