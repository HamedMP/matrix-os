import { Check, Info, Loader, Lock, X, type LucideIcon } from "lucide-react";
import type { BrowserRunStep } from "@matrix-os/contracts/browser-runs";

const STEP_ICONS: Record<BrowserRunStep["state"], { icon: LucideIcon; label: string }> = {
  done: { icon: Check, label: "Done" },
  running: { icon: Loader, label: "Running" },
  needs_you: { icon: Info, label: "Waiting for you" },
  failed: { icon: X, label: "Failed" },
  hidden: { icon: Lock, label: "Hidden: sensitive page" },
};

/** "0.9s", "1.4s"; "now" while running; "—" when the step has no time (waiting, hidden). */
export function stepTime(step: Pick<BrowserRunStep, "state" | "durationMs">): string {
  if (step.state === "running") return "now";
  if (step.durationMs === null) return "—";
  return `${(Math.round(step.durationMs / 100) / 10).toFixed(1)}s`;
}

export interface StepListProps {
  steps: readonly BrowserRunStep[];
  /** Show only the last N steps (the result panel shows 4). */
  last?: number;
  label?: string;
}

/**
 * Figma `Browser/Step` `3273:205019`: thumbnail, verb, target and time, with the state icon. A sensitive
 * page shows a grey lock tile instead of a thumbnail; its target arrives already redacted from the server.
 */
export function StepList({ steps, last, label = "Steps" }: StepListProps) {
  if (steps.length === 0) return <p className="bu-caption">No steps yet</p>;
  const shown = last ? steps.slice(-last) : steps;
  return (
    <ol className="bu-steps" aria-label={label}>
      {shown.map((step) => {
        const { icon: Icon, label: stateLabel } = STEP_ICONS[step.state];
        const hidden = step.state === "hidden";
        return (
          <li key={step.seq} className="bu-step" data-testid="browser-step" data-state={step.state}>
            <span className="bu-step-thumb" data-hidden={hidden ? "true" : undefined} aria-hidden>{hidden ? <Lock strokeWidth={1.75} /> : null}</span>
            <span className="bu-step-verb">{step.verb}</span>
            <span className="bu-step-target">{step.targetLabel}</span>
            <span className="bu-step-time">{stepTime(step)}</span>
            <span className="bu-step-icon" data-state={step.state} role="img" aria-label={stateLabel}><Icon aria-hidden strokeWidth={2} /></span>
          </li>
        );
      })}
    </ol>
  );
}
