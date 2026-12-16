"use client";

/**
 * What the composer shows above the pill (design: SysComposer): the steps of a
 * turn while Matrix thinks, what it just did with Open and a one-tap Undo, or
 * why a turn failed. The working line itself is drawn inside the pill.
 */
import { CheckIcon, CircleAlertIcon, RotateCcwIcon } from "../../lib/hugeicons";
import type { ComposerPhase } from "./types";

export interface ComposerStatusProps {
  phase: ComposerPhase;
  onOpenResult?(): void;
  onUndo?(): void;
}

export function ComposerStatus({ phase, onOpenResult, onUndo }: ComposerStatusProps) {
  if (phase.kind === "thinking" && phase.steps?.length) {
    const current = phase.step ?? 0;
    return (
      <ol aria-label="Progress" className="bb-steps">
        {phase.steps.map((step, index) => (
          <li key={step} aria-current={index === current ? "step" : undefined} data-past={index < current || undefined}>
            {step}
          </li>
        ))}
      </ol>
    );
  }
  if (phase.kind === "error") {
    return (
      <p role="alert" className="bb-toast" data-tone="error">
        <span className="bb-toast-icon" aria-hidden>
          <CircleAlertIcon size={18} strokeWidth={1.8} />
        </span>
        {phase.message}
      </p>
    );
  }
  if (phase.kind === "done") {
    return (
      <div className="bb-toast" data-tone="done">
        <span className="bb-toast-icon" aria-hidden>
          <CheckIcon size={18} strokeWidth={1.8} />
        </span>
        <span role="status">{phase.note}</span>
        {onOpenResult ? <button type="button" className="bb-toast-action" data-primary="" onClick={onOpenResult}>Open</button> : null}
        {onUndo ? (
          <button type="button" className="bb-toast-action" onClick={onUndo}>
            <RotateCcwIcon size={14} aria-hidden />
            Undo
          </button>
        ) : null}
      </div>
    );
  }
  return null;
}
