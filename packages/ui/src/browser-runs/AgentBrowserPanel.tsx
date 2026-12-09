import { useState } from "react";
import { Globe } from "lucide-react";
import type { BrowserRunsClient } from "@matrix-os/client";
import type { BrowserRun, BrowserRunStep } from "@matrix-os/contracts/browser-runs";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { SectionError, SectionLoading, SectionStaleBanner } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { ApprovalCard } from "./ApprovalCard.js";
import { ControlBar } from "./ControlBar.js";
import { displayUrl, LivePage } from "./LivePreview.js";
import { followedRun, hasActiveRun } from "./run-copy.js";
import { StepList } from "./StepList.js";
import { useLiveRefresh, BROWSER_RUNS_REFRESH_MS } from "./use-live-refresh.js";
import { useRunActions, type RunActions } from "./use-run-actions.js";

export interface AgentBrowserPanelProps {
  client: BrowserRunsClient;
  computerId: string;
  /** Promote to a full Browser tab (⌘↵). */
  onOpenInBrowser?: (url: string) => void;
  refreshMs?: number;
}

/** "codex clicks “Select”": the running step as a cursor label on the live page. */
export function cursorLabel(run: BrowserRun, steps: readonly BrowserRunStep[]): string | null {
  const running = [...steps].reverse().find((step) => step.state === "running");
  if (!running) return null;
  const target = running.targetLabel.split(" · ")[0];
  const verb = running.verb.toLowerCase();
  return `${run.actorLabel} ${/(ed|s)$/.test(verb) ? verb : `${verb}s`} ${target}`;
}

function FollowedRun({ client, run, actions, refreshMs }: { client: BrowserRunsClient; run: BrowserRun; actions: RunActions; refreshMs: number }) {
  const steps = useSectionResource((signal) => client.steps({ runId: run.runId }, { signal }), `steps:${run.runId}:${run.stepCount}:${run.revision}`);
  const [reviewing, setReviewing] = useState(false);
  const busy = actions.busyRunId === run.runId;
  const list = steps.data?.steps ?? [];
  useLiveRefresh(run.state === "browsing", steps.reload, refreshMs);
  const onAction: typeof actions.run = (action, target) => {
    if (action === "review") setReviewing(true);
    else actions.run(action, target);
  };
  return (
    <>
      <span className="bu-panel-follow">Following {run.actorLabel}</span>
      <ControlBar run={run} busy={busy} onAction={onAction} />
      <div className="bu-panel-body">
        <div className="bu-urlbar">{displayUrl(run.url) ?? "about:blank"}</div>
        {reviewing && run.state === "waiting_approval" && run.approval ? (
          <ApprovalCard approval={run.approval} computerName={run.computerName} busy={busy}
            onDecide={(decision) => { setReviewing(false); actions.decide(run, decision); }}
            onTakeControl={() => { setReviewing(false); actions.run("take_control", run); }} />
        ) : null}
        <LivePage run={run} cursorLabel={cursorLabel(run, list)} />
        {run.state === "owner_control" ? (
          <p className="bu-caption">Hand back resumes from this page.</p>
        ) : null}
        <h3 className="bu-overline">Steps</h3>
        {steps.status === "error" && !steps.data ? <SectionError title="Steps unavailable" onRetry={steps.reload} /> : <StepList steps={list} />}
      </div>
    </>
  );
}

/**
 * Right panel › Agent browser (Figma 84.1, 84.2, 84.3, 84.5, 84.17): follows the active run on this
 * computer. Control bar, URL, the live page with the agent's cursor, then the step trail. Closing the
 * panel never stops the run.
 */
export function AgentBrowserPanel({ client, computerId, onOpenInBrowser, refreshMs = BROWSER_RUNS_REFRESH_MS }: AgentBrowserPanelProps) {
  const [pinned, setPinned] = useState<string | null>(null);
  const runs = useSectionResource((signal) => client.list({ computerId, limit: 50 }, { signal }), `runs:${computerId}`);
  const actions = useRunActions(client, runs.reload, (action, target) => {
    if (action === "open" && (target.result?.url ?? target.url)) onOpenInBrowser?.(target.result?.url ?? target.url!);
    else setPinned(target.runId);
  });
  const list = runs.data?.runs ?? [];
  useLiveRefresh(hasActiveRun(list), runs.reload, refreshMs);
  const run = followedRun(list, pinned);

  if (!runs.data) {
    return runs.status === "error"
      ? <SectionError title="Agent browser unavailable" onRetry={runs.reload} />
      : <SectionLoading slow={runs.slow} label="Loading agent browser" />;
  }
  if (!run) return <EmptyState icon={Globe} title="No agent is browsing" description="Agents open pages here when a task needs the web" />;
  return (
    <div className="bu-panel st-root" data-testid="agent-browser-panel">
      {runs.status === "error" ? <SectionStaleBanner text="Showing the last update" onRetry={runs.reload} /> : null}
      {actions.error ? <p role="alert" className="bu-caption">{actions.error}</p> : null}
      <FollowedRun key={run.runId} client={client} run={run} actions={actions} refreshMs={refreshMs} />
    </div>
  );
}
