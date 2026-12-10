import type { BrowserRunsClient } from "@matrix-os/client";
import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { StepList } from "./StepList.js";

export interface BrowserRunStepsAsideProps {
  client: BrowserRunsClient;
  run: BrowserRun;
}

/**
 * The step column beside an agent-driven Browser tab (Figma 84.4). While the owner has control it says
 * since when, that input reaches this window only, and that Hand back resumes from the current page.
 * WS-9's Browser tab mounts it with `ControlBar wide` above the page.
 */
export function BrowserRunStepsAside({ client, run }: BrowserRunStepsAsideProps) {
  const steps = useSectionResource((signal) => client.steps({ runId: run.runId }, { signal }), `steps:${run.runId}:${run.stepCount}:${run.revision}`);
  const since = run.state === "owner_control" && run.controlSince
    ? new Date(run.controlSince).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false })
    : null;
  return (
    <aside className="bu-panel-body ph-no-capture" aria-label="Agent steps" data-testid="browser-tab-steps">
      <h3 className="bu-overline">Steps</h3>
      <StepList steps={steps.data?.steps ?? []} />
      {since ? (
        <>
          <span className="bu-caption">Control since {since} · this window only</span>
          <span className="bu-caption">Hand back resumes from this page.</span>
        </>
      ) : null}
    </aside>
  );
}
