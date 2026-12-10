import type { ReactNode } from "react";
import { Check, Pencil } from "lucide-react";
import { Pill } from "../studio/primitives/Pill.js";
import { PLAN_MODE_SENTENCE } from "./composer/plan-mode.js";
import "./chat-plan-card.css";

/** Figma 34.12: the selected Plan mode is visible above the Studio transcript. */
export function ChatPlanModeNotice() {
  return (
    <div className="st-plan-mode-notice" role="status" aria-label="Plan mode">
      <Pill tone="info">Plan mode</Pill>
      <span>{PLAN_MODE_SENTENCE}</span>
    </div>
  );
}

export interface ChatPlanCardProps {
  /** Short name of the plan ("Reconnect fix"); omitted, the header shows only the step count. */
  title?: string;
  /** The reply's top-level numbered list. */
  steps?: string[];
  /** The reply body, when the plan isn't a numbered list. */
  body?: ReactNode;
  /** Only when the harness reports one ("about 25 min"). */
  estimate?: string;
  onApprove: () => void;
  /** Disables Approve and says why ("Send or clear your draft first"). */
  approveDisabledReason?: string;
  onEdit?: () => void;
  onKeepPlanning?: () => void;
  /** Shortcut hint on Approve; the host owns the key handling. */
  approveShortcut?: string;
}

/**
 * Figma 83.5 Plan card (`3246:202735`): a Plan-mode reply waiting for approval. Presentational; the host mounts it on
 * the latest completed Plan run and owns approve (Act-mode follow-up), edit and keep-planning behaviour.
 */
export function ChatPlanCard({
  title, steps = [], body, estimate, onApprove, approveDisabledReason, onEdit, onKeepPlanning, approveShortcut = "⌘↩",
}: ChatPlanCardProps) {
  const count = steps.length > 0 ? `${steps.length} ${steps.length === 1 ? "step" : "steps"}` : undefined;
  const summary = [title, count, estimate].filter(Boolean).join(" · ");
  return (
    <section className="st-plan" aria-label={title ? `Plan: ${title}` : "Plan"}>
      <div className="st-plan-head">
        <span className="st-plan-pill">Plan mode</span>
        {summary ? <span className="st-plan-summary">{summary}</span> : null}
        <span className="st-plan-spacer" />
        {onEdit ? (
          <button type="button" className="st-plan-icon" aria-label="Edit plan in the composer" title="Edit plan" onClick={onEdit}>
            <Pencil aria-hidden strokeWidth={1.75} />
          </button>
        ) : null}
      </div>
      {steps.length > 0 ? (
        <ol className="st-plan-steps">
          {steps.map((step, index) => (
            <li key={index} className="st-plan-step">
              <span className="st-plan-num" aria-hidden>{index + 1}</span>
              <span className="st-plan-text">{step}</span>
            </li>
          ))}
        </ol>
      ) : body ? <div className="st-plan-body">{body}</div> : null}
      <div className="st-plan-actions">
        <button type="button" className="st-plan-btn" data-variant="primary" disabled={Boolean(approveDisabledReason)}
          aria-label={`Approve plan${approveShortcut ? ` (${approveShortcut})` : ""}`} onClick={onApprove}>
          <Check aria-hidden strokeWidth={2} />
          <span>Approve plan{approveShortcut ? <kbd className="st-plan-kbd"> {approveShortcut}</kbd> : null}</span>
        </button>
        {onEdit ? (
          <button type="button" className="st-plan-btn" data-variant="secondary" onClick={onEdit}>
            <Pencil aria-hidden strokeWidth={1.75} />
            <span>Edit plan</span>
          </button>
        ) : null}
        {onKeepPlanning ? <button type="button" className="st-plan-btn" data-variant="ghost" onClick={onKeepPlanning}>Keep planning</button> : null}
        <span className="st-plan-spacer" />
        <span className="st-plan-caption" role={approveDisabledReason ? "status" : undefined}>
          {approveDisabledReason ?? "Approving switches to Act mode, same agent"}
        </span>
      </div>
    </section>
  );
}
