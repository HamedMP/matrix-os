import type { BrowserRunStep } from "@matrix-os/contracts/browser-runs";
import { Status } from "../studio/primitives/Status.js";
import type { StudioStatusKind } from "../studio/icon-map.js";

const STEP_STATUS: Record<BrowserRunStep["state"], StudioStatusKind> = {
  done: "done", running: "working", needs_you: "needs-you", failed: "failed", hidden: "none",
};

function took(ms: number | null): string {
  if (ms === null) return "now";
  return ms < 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 100) / 10}s`;
}

/** Figma `Browser/Step` `3273:205019`: thumbnail, verb, target and time. Sensitive pages read "hidden". */
export function StepList({ steps }: { steps: readonly BrowserRunStep[] }) {
  if (steps.length === 0) return <p className="sx-meta">No steps yet</p>;
  return (
    <ol className="sx-list" aria-label="Steps">
      {steps.map((step) => (
        <li key={step.seq} className="sx-list-row" data-testid="browser-step">
          <span className="sx-thumb" aria-hidden />
          <span className="sx-card-title">{step.verb}</span>
          <span className="sx-meta sx-mono">{step.state === "hidden" ? "hidden: sensitive page" : step.targetLabel}</span>
          <span className="sx-spacer" />
          <span className="sx-meta">{took(step.durationMs)}</span>
          <Status status={STEP_STATUS[step.state]} />
        </li>
      ))}
    </ol>
  );
}
